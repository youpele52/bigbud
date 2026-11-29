/**
 * GitStatus - Status, upstream refresh, commit, push, and pull operations.
 *
 * @module GitStatus
 */
import { Effect, Path } from "effect";

import { type GitCoreShape } from "../Services/GitCore.ts";
import { type GitHelpers } from "./GitCoreExecutor.ts";
import { GitCommandError } from "@bigbud/contracts";
import { createGitCommandError, isMissingGitCwdError } from "./GitCoreUtils.ts";
import { makeRemoteOps } from "./GitStatus.remotes.ts";
import { makeUpstreamOps } from "./GitStatus.upstream.ts";
import { makeCommitOps } from "./GitStatus.commit.ts";
import { makeReadStatusDetails } from "./GitStatus.details.ts";
import { gitMutationOperationId } from "./GitCoreExecutor.ts";
import { makeDiscardSelectedChanges } from "./GitStatus.discard.ts";
import { makeSelectedPullThroughOwner } from "./GitStatus.pull.ts";
import { makeSelectedPushThroughRoute } from "./GitStatus.push.ts";
import { fetchThroughSelectedRoute } from "./GitCore.fetchRoute.hosts.ts";
import {
  makeSystemWorkspaceTrash,
  type WorkspaceTrash,
} from "../../workspace/Layers/WorkspaceTrash.ts";
import {
  isInitiatingGitTransportDisabled,
  type GitExecutionLane,
} from "./GitCore.initiatingFence.ts";

export interface GitStatusOps {
  statusDetails: GitCoreShape["statusDetails"];
  statusDetailsLocal: GitCoreShape["statusDetailsLocal"];
  status: GitCoreShape["status"];
  prepareCommitContext: GitCoreShape["prepareCommitContext"];
  commit: GitCoreShape["commit"];
  pushCurrentBranch: GitCoreShape["pushCurrentBranch"];
  pullCurrentBranch: GitCoreShape["pullCurrentBranch"];
  fetch: GitCoreShape["fetch"];
  discardChanges: GitCoreShape["discardChanges"];
  readRangeContext: GitCoreShape["readRangeContext"];
  readConfigValue: GitCoreShape["readConfigValue"];
}

export const makeGitStatusOps = Effect.fn("makeGitStatusOps")(function* (
  helpers: GitHelpers,
  path: Path.Path,
  lane: GitExecutionLane,
  trashOverride?: WorkspaceTrash,
  /** Direct SSH targets use bounded reads and owner-supported recipes. */
  options?: {
    readonly boundedUntrackedCounts?: boolean;
    readonly skipStatusRemoteRefresh?: boolean;
    readonly directOwner?: boolean;
  },
) {
  const { executeGit, runGit, runGitStdout } = helpers;
  const initiatingTransportDisabled = () => isInitiatingGitTransportDisabled(lane);

  const remoteOps = makeRemoteOps(helpers, path);
  const upstreamOps = yield* makeUpstreamOps(
    helpers,
    path,
    remoteOps,
    initiatingTransportDisabled,
    options,
  );
  const { prepareCommitContext, commit, readRangeContext, readConfigValue } =
    makeCommitOps(helpers);

  const {
    originRemoteExists,
    branchExists,
    remoteBranchExists,
    resolvePrimaryRemoteName,
    resolvePushRemoteName,
  } = remoteOps;
  const {
    resolveCurrentUpstream,
    defaultFetchRemote,
    lastFetchForStatus,
    rememberExplicitFetch,
    refreshStatusUpstreamIfStale,
    resolveBaseBranchForNoUpstream,
    computeAheadCountAgainstBase,
  } = upstreamOps;
  const readStatusDetails = makeReadStatusDetails({
    executeGit,
    runGitStdout,
    originRemoteExists,
    computeAheadCountAgainstBase,
    allowPathNumstat: () => options?.boundedUntrackedCounts !== true,
    allowUntrackedCount: () => options?.boundedUntrackedCounts === true,
  });

  const statusDetails: GitCoreShape["statusDetails"] = Effect.fn("statusDetails")(function* (cwd) {
    yield* refreshStatusUpstreamIfStale(cwd).pipe(
      Effect.catchIf(isMissingGitCwdError, () => Effect.void),
      Effect.ignoreCause({ log: true }),
    );
    const details = yield* readStatusDetails(cwd, "GitCore.statusDetails");
    const lastFetchAt = yield* lastFetchForStatus(cwd).pipe(Effect.orElseSucceed(() => null));
    return { ...details, lastFetchAt };
  });

  /**
   * Like `statusDetails` but skips the upstream fetch refresh — reads only local state.
   * Used by the broadcaster to publish low-latency local status without triggering
   * a remote fetch on every call.
   */
  const statusDetailsLocal: GitCoreShape["statusDetailsLocal"] = Effect.fn("statusDetailsLocal")(
    function* (cwd) {
      return yield* readStatusDetails(cwd, "GitCore.statusDetailsLocal");
    },
  );

  const status: GitCoreShape["status"] = (input) =>
    statusDetails(input.cwd).pipe(
      Effect.map((details) => ({
        isRepo: details.isRepo,
        hasOriginRemote: details.hasOriginRemote,
        isDefaultBranch: details.isDefaultBranch,
        branch: details.branch,
        hasWorkingTreeChanges: details.hasWorkingTreeChanges,
        workingTree: details.workingTree,
        hasUpstream: details.hasUpstream,
        aheadCount: details.aheadCount,
        behindCount: details.behindCount,
        lastFetchAt: details.lastFetchAt ?? null,
        pr: null,
      })),
    );

  // Lazily bound: statusDetailsLocal is defined later in this function.
  const pushThroughSelectedRoute = (cwd: string, fallbackBranch: string | null) =>
    makeSelectedPushThroughRoute({
      statusDetailsLocal,
      resolveCurrentUpstream,
      resolvePushRemoteName,
      helpers,
    })(cwd, fallbackBranch);

  const pushCurrentBranch: GitCoreShape["pushCurrentBranch"] = Effect.fn("pushCurrentBranch")(
    function* (cwd, fallbackBranch, _executionTargetId, operationId) {
      if (initiatingTransportDisabled()) {
        return yield* pushThroughSelectedRoute(cwd, fallbackBranch);
      }
      const details = yield* statusDetails(cwd);
      const branch = details.branch ?? fallbackBranch;
      if (!branch) {
        return yield* createGitCommandError(
          "GitCore.pushCurrentBranch",
          cwd,
          ["push"],
          "Cannot push from detached HEAD.",
        );
      }

      const hasNoLocalDelta = details.aheadCount === 0 && details.behindCount === 0;
      if (hasNoLocalDelta) {
        if (details.hasUpstream) {
          return {
            status: "skipped_up_to_date" as const,
            branch,
            ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
          };
        }

        const comparableBaseBranch = yield* resolveBaseBranchForNoUpstream(cwd, branch).pipe(
          Effect.catch(() => Effect.succeed(null)),
        );
        if (comparableBaseBranch) {
          const publishRemoteName = yield* resolvePushRemoteName(cwd, branch).pipe(
            Effect.catch(() => Effect.succeed(null)),
          );
          if (!publishRemoteName) {
            return {
              status: "skipped_up_to_date" as const,
              branch,
            };
          }

          const hasRemoteBranch = yield* remoteBranchExists(cwd, publishRemoteName, branch).pipe(
            Effect.catch(() => Effect.succeed(false)),
          );
          if (hasRemoteBranch) {
            return {
              status: "skipped_up_to_date" as const,
              branch,
            };
          }
        }
      }

      if (!details.hasUpstream) {
        const publishRemoteName = yield* resolvePushRemoteName(cwd, branch);
        if (!publishRemoteName) {
          return yield* createGitCommandError(
            "GitCore.pushCurrentBranch",
            cwd,
            ["push"],
            "Cannot push because no git remote is configured for this repository.",
          );
        }
        yield* runGit(
          "GitCore.pushCurrentBranch.pushWithUpstream",
          cwd,
          ["push", "-u", publishRemoteName, `HEAD:refs/heads/${branch}`],
          false,
          { operationId: gitMutationOperationId(operationId, "pushWithUpstream") },
        );
        return {
          status: "pushed" as const,
          branch,
          upstreamBranch: `${publishRemoteName}/${branch}`,
          setUpstream: true,
        };
      }

      const currentUpstream = yield* resolveCurrentUpstream(cwd).pipe(
        Effect.catch(() => Effect.succeed(null)),
      );
      if (currentUpstream) {
        yield* runGit(
          "GitCore.pushCurrentBranch.pushUpstream",
          cwd,
          ["push", currentUpstream.remoteName, `HEAD:${currentUpstream.upstreamBranch}`],
          false,
          { operationId: gitMutationOperationId(operationId, "pushUpstream") },
        );
        return {
          status: "pushed" as const,
          branch,
          upstreamBranch: currentUpstream.upstreamRef,
          setUpstream: false,
        };
      }

      yield* runGit("GitCore.pushCurrentBranch.push", cwd, ["push"], false, {
        operationId: gitMutationOperationId(operationId, "push"),
      });
      return {
        status: "pushed" as const,
        branch,
        ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
        setUpstream: false,
      };
    },
  );

  const pullThroughSelectedOwner = makeSelectedPullThroughOwner({
    statusDetailsLocal,
    resolveCurrentUpstream,
    executeGit,
    runGitStdout,
  });

  const pullCurrentBranch: GitCoreShape["pullCurrentBranch"] = Effect.fn("pullCurrentBranch")(
    function* (cwd, _executionTargetId, operationId) {
      if (initiatingTransportDisabled()) {
        return yield* pullThroughSelectedOwner(cwd, operationId);
      }
      const details = yield* statusDetails(cwd);
      const branch = details.branch;
      if (!branch) {
        return yield* createGitCommandError(
          "GitCore.pullCurrentBranch",
          cwd,
          ["pull", "--ff-only"],
          "Cannot pull from detached HEAD.",
        );
      }
      if (!details.hasUpstream) {
        return yield* createGitCommandError(
          "GitCore.pullCurrentBranch",
          cwd,
          ["pull", "--ff-only"],
          "Current branch has no upstream configured. Push with upstream first.",
        );
      }
      if (details.hasWorkingTreeChanges) {
        return yield* createGitCommandError(
          "GitCore.pullCurrentBranch",
          cwd,
          ["pull", "--ff-only"],
          "Cannot pull with uncommitted working tree changes. Commit or stash them first.",
        );
      }
      const beforeSha = yield* runGitStdout(
        "GitCore.pullCurrentBranch.beforeSha",
        cwd,
        ["rev-parse", "HEAD"],
        true,
      ).pipe(Effect.map((stdout) => stdout.trim()));
      yield* executeGit("GitCore.pullCurrentBranch.pull", cwd, ["pull", "--ff-only"], {
        timeoutMs: 30_000,
        fallbackErrorMessage: "git pull failed",
        operationId: gitMutationOperationId(operationId, "pull"),
      });
      const afterSha = yield* runGitStdout(
        "GitCore.pullCurrentBranch.afterSha",
        cwd,
        ["rev-parse", "HEAD"],
        true,
      ).pipe(Effect.map((stdout) => stdout.trim()));

      const refreshed = yield* statusDetails(cwd);
      return {
        status: beforeSha.length > 0 && beforeSha === afterSha ? "skipped_up_to_date" : "pulled",
        branch,
        upstreamBranch: refreshed.upstreamRef,
      };
    },
  );

  const fetch: GitCoreShape["fetch"] = Effect.fn("fetch")(
    function* (cwd, _executionTargetId, operationId) {
      const hasOrigin = yield* originRemoteExists(cwd);
      if (!hasOrigin) {
        return yield* new GitCommandError({
          operation: "GitCore.fetch",
          command: "fetch",
          cwd,
          detail: 'No "origin" remote configured.',
        });
      }

      if (initiatingTransportDisabled()) {
        yield* fetchThroughSelectedRoute(
          {
            cwd,
            remoteName: "origin",
            refspecs: [],
            timeoutMs: 30_000,
          },
          runGitStdout,
        );
        yield* rememberExplicitFetch(cwd, "origin").pipe(Effect.ignore);
        return { status: "fetched" as const };
      }

      const fetchRemote = yield* defaultFetchRemote(cwd).pipe(Effect.orElseSucceed(() => null));
      yield* executeGit("GitCore.fetch", cwd, ["fetch", "--quiet"], {
        timeoutMs: 30_000,
        fallbackErrorMessage: "git fetch failed",
        operationId: gitMutationOperationId(operationId, "fetch"),
      });

      yield* rememberExplicitFetch(cwd, fetchRemote).pipe(Effect.ignore);
      return { status: "fetched" as const };
    },
  );

  const discardSelectedChanges = makeDiscardSelectedChanges({
    executeGit,
    path,
    readListedPaths: (cwd) =>
      readStatusDetails(cwd, "GitCore.statusDetailsLocal").pipe(
        Effect.map((details) => details.workingTree.files.map((file) => file.path)),
      ),
    // Only the initiating lane runs on this machine; remote targets delete through git.
    trash: lane === "initiating" ? (trashOverride ?? makeSystemWorkspaceTrash()) : undefined,
  });

  const discardChanges: GitCoreShape["discardChanges"] = Effect.fn("discardChanges")(
    function* (cwd, _executionTargetId, operationId, selection) {
      if (selection) return yield* discardSelectedChanges(cwd, selection, operationId);
      yield* executeGit("GitCore.discardChanges", cwd, ["checkout", "--", "."], {
        timeoutMs: 15_000,
        fallbackErrorMessage: "Failed to discard working tree changes",
        operationId: gitMutationOperationId(operationId, "discard"),
      });
    },
  );

  return {
    statusDetails,
    statusDetailsLocal,
    status,
    prepareCommitContext,
    commit,
    pushCurrentBranch,
    pullCurrentBranch,
    fetch,
    discardChanges,
    readRangeContext,
    readConfigValue,
    // Expose helpers needed by other modules
    originRemoteExists,
    branchExists,
    remoteBranchExists,
    resolvePrimaryRemoteName,
    resolveCurrentUpstream,
    resolvePushRemoteName,
    resolveBaseBranchForNoUpstream,
  };
});

export type GitStatusOpsResult =
  Awaited<ReturnType<typeof makeGitStatusOps>> extends Effect.Effect<infer A, any, any> ? A : never;
