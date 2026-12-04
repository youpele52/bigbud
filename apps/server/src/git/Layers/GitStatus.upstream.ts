/**
 * GitStatus.upstream - Upstream ref resolution and background refresh cache.
 *
 * @module GitStatus.upstream
 */
import { Cache, Duration, Effect, Exit, Path, Option } from "effect";
import { RemoteAgentGitActionBinding } from "../../remote-agent/remoteAgentGit.action.ts";
import { asSshOwnerBackground } from "../../ssh/sshOwnerBackground.ts";

import { GitCommandError } from "@bigbud/contracts";
import { parseRemoteNames } from "../remoteRefs.ts";
import {
  parseUpstreamRefWithRemoteNames,
  parseUpstreamRefByFirstSeparator,
} from "./GitCoreUtils.ts";
import { isInitiatingTransportUnavailable } from "./GitCore.initiatingTransport.ts";
import { fetchThroughSelectedRoute } from "./GitCore.fetchRoute.hosts.ts";
import { StatusRemoteRefreshCacheKey, type GitHelpers } from "./GitCoreExecutor.ts";
import { type RemoteOps } from "./GitStatus.remotes.ts";
import { ownerRepositoryPath, porcelainLinesToNul } from "./WorktreeInventory.owner.ts";
import { parseWorktreeInventory } from "./WorktreeInventory.ts";

const DEFAULT_BASE_BRANCH_CANDIDATES = ["main", "master"] as const;

const STATUS_UPSTREAM_REFRESH_INTERVAL = Duration.seconds(15);
const STATUS_UPSTREAM_REFRESH_TIMEOUT = Duration.seconds(5);
const STATUS_UPSTREAM_REFRESH_FAILURE_COOLDOWN = Duration.seconds(5);
const STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY = 2_048;
// An SSH remote without a bound owner transport will not change by retrying; back off hard.
const STATUS_UPSTREAM_REFRESH_REFUSED_COOLDOWN = Duration.minutes(10);
const fetchKey = (gitCommonDir: string, remoteName: string) =>
  JSON.stringify([gitCommonDir, remoteName]);

export const makeUpstreamOps = Effect.fn("makeUpstreamOps")(function* (
  helpers: GitHelpers,
  path: Path.Path,
  remoteOps: RemoteOps,
  initiatingTransportDisabled: () => boolean,
  options?: { readonly skipStatusRemoteRefresh?: boolean; readonly directOwner?: boolean },
) {
  const { executeGit, runGitStdout } = helpers;
  const {
    branchExists,
    remoteBranchExists,
    resolveDefaultBranchName,
    resolvePrimaryRemoteName,
    resolveGitCommonDir,
  } = remoteOps;

  const resolveCurrentUpstream = Effect.fn("resolveCurrentUpstream")(function* (cwd: string) {
    const upstreamRef = yield* runGitStdout(
      "GitCore.resolveCurrentUpstream",
      cwd,
      ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));

    if (upstreamRef.length === 0 || upstreamRef === "@{upstream}") {
      return null;
    }

    const remoteNames = yield* runGitStdout("GitCore.listRemoteNames", cwd, ["remote"]).pipe(
      Effect.map(parseRemoteNames),
      Effect.catch(() => Effect.succeed<ReadonlyArray<string>>([])),
    );
    return (
      parseUpstreamRefWithRemoteNames(upstreamRef, remoteNames) ??
      parseUpstreamRefByFirstSeparator(upstreamRef)
    );
  });

  // Only successful fetches observed by this target's operation bundle are recorded.
  // FETCH_HEAD mtime is not proof of success: Git may truncate it before a failed fetch.
  const fetchedAt = new Map<string, string>();
  const repositoryFetchedAt = new Map<string, string>();
  const rememberFetch = (gitCommonDir: string, remoteName: string | null) => {
    const timestamp = new Date().toISOString();
    if (remoteName !== null) {
      const key = fetchKey(gitCommonDir, remoteName);
      fetchedAt.delete(key);
      fetchedAt.set(key, timestamp);
    }
    repositoryFetchedAt.delete(gitCommonDir);
    repositoryFetchedAt.set(gitCommonDir, timestamp);
    if (fetchedAt.size > 2_048) fetchedAt.delete(fetchedAt.keys().next().value!);
    if (repositoryFetchedAt.size > 2_048)
      repositoryFetchedAt.delete(repositoryFetchedAt.keys().next().value!);
  };
  const repositoryKey = Effect.fn("fetchRepositoryKey")(function* (cwd: string) {
    if (!options?.directOwner) return yield* resolveGitCommonDir(cwd);
    const result = yield* executeGit("worktree.inventory", cwd, [
      "worktree",
      "list",
      "--porcelain",
    ]);
    return yield* Effect.try({
      try: () => {
        if (result.stdoutTruncated) throw new Error("Truncated worktree inventory");
        return ownerRepositoryPath(parseWorktreeInventory(porcelainLinesToNul(result.stdout)));
      },
      catch: () =>
        new GitCommandError({
          operation: "fetchRepositoryKey",
          command: "git worktree list",
          cwd,
          detail: "Invalid worktree inventory.",
        }),
    });
  });
  // Do not attribute a fetch to a remote if its selection cannot be established.
  const defaultFetchRemote = Effect.fn("defaultFetchRemote")(function* (cwd: string) {
    const branch = yield* executeGit(
      "GitCore.fetchBranch",
      cwd,
      ["symbolic-ref", "--short", "HEAD"],
      { allowNonZeroExit: true },
    );
    if (branch.code !== 0 || !branch.stdout.trim()) return null;
    const remote = yield* executeGit(
      "GitCore.fetchBranchRemote",
      cwd,
      ["config", "--get", `branch.${branch.stdout.trim()}.remote`],
      { allowNonZeroExit: true },
    );
    if (remote.code === 1) return "origin";
    return remote.code === 0 ? remote.stdout.trim() || null : null;
  });
  const lastFetchForStatus = Effect.fn("lastFetchForStatus")(function* (cwd: string) {
    if (repositoryFetchedAt.size === 0) return null;
    const upstream = yield* resolveCurrentUpstream(cwd);
    const repository = yield* repositoryKey(cwd);
    // With no upstream the display describes the latest fetch of any remote in this repository.
    return upstream
      ? (fetchedAt.get(fetchKey(repository, upstream.remoteName)) ?? null)
      : (repositoryFetchedAt.get(repository) ?? null);
  });
  const rememberExplicitFetch = Effect.fn("rememberExplicitFetch")(function* (
    cwd: string,
    onlyRemote?: string | null,
  ) {
    const remoteName =
      onlyRemote === undefined
        ? yield* defaultFetchRemote(cwd).pipe(Effect.orElseSucceed(() => null))
        : onlyRemote;
    rememberFetch(yield* repositoryKey(cwd), remoteName);
  });

  const fetchRemoteForStatus = (
    gitCommonDir: string,
    remoteName: string,
  ): Effect.Effect<boolean, GitCommandError> =>
    Effect.gen(function* () {
      const fetchCwd =
        path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
      if (initiatingTransportDisabled()) {
        yield* fetchThroughSelectedRoute(
          {
            cwd: fetchCwd,
            remoteName,
            refspecs: [],
            timeoutMs: Duration.toMillis(STATUS_UPSTREAM_REFRESH_TIMEOUT),
          },
          runGitStdout,
        );
        return true;
      }
      const result = yield* executeGit(
        "GitCore.fetchRemoteForStatus",
        fetchCwd,
        ["--git-dir", gitCommonDir, "fetch", "--quiet", "--no-tags", remoteName],
        {
          allowNonZeroExit: true,
          timeoutMs: Duration.toMillis(STATUS_UPSTREAM_REFRESH_TIMEOUT),
        },
      );
      return result.code === 0;
    });

  const refreshStatusRemoteCacheEntry = Effect.fn("refreshStatusRemoteCacheEntry")(function* (
    cacheKey: StatusRemoteRefreshCacheKey,
  ) {
    // The upstream refresh is automatic: it never takes an SSH target's sign-in prompt.
    return yield* fetchRemoteForStatus(cacheKey.gitCommonDir, cacheKey.remoteName).pipe(
      asSshOwnerBackground,
      Effect.tap((success) =>
        Effect.sync(() => {
          if (success) rememberFetch(cacheKey.gitCommonDir, cacheKey.remoteName);
        }),
      ),
      Effect.as("fetched" as const),
      Effect.catchIf(isInitiatingTransportUnavailable, () =>
        Effect.logInfo(
          "Background upstream refresh skipped: this remote needs an owner-controlled transport that is not bound.",
        ).pipe(
          Effect.annotateLogs({ remoteName: cacheKey.remoteName }),
          Effect.as("refused" as const),
        ),
      ),
    );
  });

  const statusRemoteRefreshCache = yield* Cache.makeWith({
    capacity: STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY,
    lookup: refreshStatusRemoteCacheEntry,
    timeToLive: (exit) =>
      Exit.isSuccess(exit)
        ? exit.value === "refused"
          ? STATUS_UPSTREAM_REFRESH_REFUSED_COOLDOWN
          : STATUS_UPSTREAM_REFRESH_INTERVAL
        : STATUS_UPSTREAM_REFRESH_FAILURE_COOLDOWN,
  });

  const refreshStatusUpstreamIfStale = Effect.fn("refreshStatusUpstreamIfStale")(function* (
    cwd: string,
  ) {
    // A shared cache's lookup context is not a logical action's pinned generation.
    // Mutations use current local tracking refs; observational refresh remains independently cached.
    if (Option.isSome(yield* Effect.serviceOption(RemoteAgentGitActionBinding))) return;
    // A direct SSH target's owner serves no fetch: probing for one would only be refused.
    if (options?.skipStatusRemoteRefresh === true) return;
    const upstream = yield* resolveCurrentUpstream(cwd);
    if (!upstream) return;
    const gitCommonDir = yield* resolveGitCommonDir(cwd);
    yield* Cache.get(
      statusRemoteRefreshCache,
      new StatusRemoteRefreshCacheKey({
        gitCommonDir,
        remoteName: upstream.remoteName,
      }),
    );
  });

  const resolveBaseBranchForNoUpstream = Effect.fn("resolveBaseBranchForNoUpstream")(function* (
    cwd: string,
    branch: string,
  ) {
    const configuredBaseBranch = yield* runGitStdout(
      "GitCore.resolveBaseBranchForNoUpstream.config",
      cwd,
      ["config", "--get", `branch.${branch}.gh-merge-base`],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));

    const primaryRemoteName = yield* resolvePrimaryRemoteName(cwd).pipe(
      Effect.catch(() => Effect.succeed(null)),
    );
    const defaultBranch =
      primaryRemoteName === null ? null : yield* resolveDefaultBranchName(cwd, primaryRemoteName);
    const candidates = [
      configuredBaseBranch.length > 0 ? configuredBaseBranch : null,
      defaultBranch,
      ...DEFAULT_BASE_BRANCH_CANDIDATES,
    ];

    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }

      const remotePrefix =
        primaryRemoteName && primaryRemoteName !== "origin" ? `${primaryRemoteName}/` : null;
      const normalizedCandidate = candidate.startsWith("origin/")
        ? candidate.slice("origin/".length)
        : remotePrefix && candidate.startsWith(remotePrefix)
          ? candidate.slice(remotePrefix.length)
          : candidate;
      if (normalizedCandidate.length === 0 || normalizedCandidate === branch) {
        continue;
      }

      if (yield* branchExists(cwd, normalizedCandidate)) {
        return normalizedCandidate;
      }

      if (
        primaryRemoteName &&
        (yield* remoteBranchExists(cwd, primaryRemoteName, normalizedCandidate))
      ) {
        return `${primaryRemoteName}/${normalizedCandidate}`;
      }
    }

    return null;
  });

  const computeAheadCountAgainstBase = Effect.fn("computeAheadCountAgainstBase")(function* (
    cwd: string,
    branch: string,
  ) {
    const baseBranch = yield* resolveBaseBranchForNoUpstream(cwd, branch);
    if (!baseBranch) {
      return 0;
    }

    const result = yield* executeGit(
      "GitCore.computeAheadCountAgainstBase",
      cwd,
      ["rev-list", "--count", `${baseBranch}..HEAD`],
      { allowNonZeroExit: true },
    );
    if (result.code !== 0) {
      return 0;
    }

    const parsed = Number.parseInt(result.stdout.trim(), 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  });

  return {
    resolveCurrentUpstream,
    defaultFetchRemote,
    lastFetchForStatus,
    rememberExplicitFetch,
    refreshStatusUpstreamIfStale,
    resolveBaseBranchForNoUpstream,
    computeAheadCountAgainstBase,
  };
});

export type UpstreamOps =
  Awaited<ReturnType<typeof makeUpstreamOps>> extends Effect.Effect<infer A, any, any> ? A : never;
