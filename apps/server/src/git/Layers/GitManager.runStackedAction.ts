import { Effect, Option, Ref } from "effect";

import { effectiveTextGenerationModel } from "./InternalTextGeneration.effective.ts";
import type {
  GitActionProgressPhase,
  GitRunStackedActionResult,
  GitManagerServiceError,
} from "@bigbud/contracts";

import type { GitManagerShape } from "../Services/GitManager.ts";
import type { GitCoreShape } from "../Services/GitCore.ts";
import type { ServerSettingsShape } from "../../ws/serverSettings.ts";

import { isCommitAction, type CommitAndBranchSuggestion } from "./GitManager.types.ts";
import { createProgressEmitter } from "./GitManager.progress.ts";
import { gitManagerError } from "./GitManager.prUtils.ts";
import { gitMutationOperationId } from "./GitCoreExecutor.helpers.ts";
import type { makeCommitStep } from "./GitManager.commitStep.ts";
import type { makePrLookup } from "./GitManager.prLookup.ts";
import type { makePrStep } from "./GitManager.prStep.ts";
import { getConfiguredRemoteAgentComposition } from "../../remote-agent/remoteAgentDefault.ts";
import {
  reserveRemoteAgentGitAction,
  RemoteAgentGitActionBinding,
  completeRemoteAgentGitAction,
} from "../../remote-agent/remoteAgentGit.action.ts";
import { isLocalExecutionTarget } from "../../executionTargets.ts";
import { isRemoteAgentExecutionTarget } from "../../remote-agent/remoteAgentDefault.ts";

export function makeRunStackedActionStep(input: {
  gitCore: GitCoreShape;
  serverSettingsService: ServerSettingsShape;
  commitStep: ReturnType<typeof makeCommitStep>;
  prLookup: ReturnType<typeof makePrLookup>;
  prStep: ReturnType<typeof makePrStep>;
  invalidateStatus: (cwd: string) => Effect.Effect<void>;
}) {
  const { gitCore, serverSettingsService, commitStep, prLookup, prStep, invalidateStatus } = input;
  const { runFeatureBranchStep, runCommitStep } = commitStep;
  const { buildCompletionToast } = prLookup;
  const { runPrStep } = prStep;

  const runStackedAction: GitManagerShape["runStackedAction"] = Effect.fn("runStackedAction")(
    function* (input, options) {
      const progress = createProgressEmitter(input, options);
      const currentPhase = yield* Ref.make<Option.Option<GitActionProgressPhase>>(Option.none());

      const runAction = Effect.fn("runStackedAction.runAction")(function* (): Effect.fn.Return<
        GitRunStackedActionResult,
        GitManagerServiceError
      > {
        const initialStatus = yield* gitCore.statusDetails(input.cwd, input.executionTargetId);
        const wantsCommit = isCommitAction(input.action);
        const wantsPush =
          input.action === "push" ||
          input.action === "commit_push" ||
          input.action === "commit_push_pr" ||
          (input.action === "create_pr" &&
            (!initialStatus.hasUpstream || initialStatus.aheadCount > 0));
        const wantsPr = input.action === "create_pr" || input.action === "commit_push_pr";

        if (input.featureBranch && !wantsCommit) {
          return yield* gitManagerError(
            "runStackedAction",
            "Feature-branch checkout is only supported for commit actions.",
          );
        }
        if (input.action === "push" && initialStatus.hasWorkingTreeChanges) {
          return yield* gitManagerError(
            "runStackedAction",
            "Commit or stash local changes before pushing.",
          );
        }
        if (input.action === "create_pr" && initialStatus.hasWorkingTreeChanges) {
          return yield* gitManagerError(
            "runStackedAction",
            "Commit local changes before creating a PR.",
          );
        }

        const phases: GitActionProgressPhase[] = [
          ...(input.featureBranch ? (["branch"] as const) : []),
          ...(wantsCommit ? (["commit"] as const) : []),
          ...(wantsPush ? (["push"] as const) : []),
          ...(wantsPr ? (["pr"] as const) : []),
        ];

        yield* progress.emit({
          kind: "action_started",
          phases,
        });

        if (!input.featureBranch && wantsPush && !initialStatus.branch) {
          return yield* gitManagerError("runStackedAction", "Cannot push from detached HEAD.");
        }
        if (!input.featureBranch && wantsPr && !initialStatus.branch) {
          return yield* gitManagerError(
            "runStackedAction",
            "Cannot create a pull request from detached HEAD.",
          );
        }

        let branchStep: { status: "created" | "skipped_not_requested"; name?: string };
        let commitMessageForStep = input.commitMessage;
        let preResolvedCommitSuggestion: CommitAndBranchSuggestion | undefined = undefined;

        const modelSelection = yield* serverSettingsService.getSettings.pipe(
          Effect.flatMap((settings) =>
            effectiveTextGenerationModel(
              settings.textGenerationModelSelection,
              options?.successfulModelSelection,
            ),
          ),
          Effect.mapError((cause) =>
            gitManagerError("runStackedAction", "Failed to get server settings.", cause),
          ),
        );

        if (input.featureBranch) {
          yield* Ref.set(currentPhase, Option.some("branch"));
          yield* progress.emit({
            kind: "phase_started",
            phase: "branch",
            label: "Preparing feature branch...",
          });
          const result = yield* runFeatureBranchStep(
            modelSelection,
            input.cwd,
            initialStatus.branch,
            input.commitMessage,
            input.filePaths,
            input.executionTargetId,
            input.actionId,
            options?.successfulModelSelection,
          );
          branchStep = result.branchStep;
          commitMessageForStep = result.resolvedCommitMessage;
          preResolvedCommitSuggestion = result.resolvedCommitSuggestion;
        } else {
          branchStep = { status: "skipped_not_requested" as const };
        }

        const currentBranch = branchStep.name ?? initialStatus.branch;
        const commitAction = isCommitAction(input.action) ? input.action : null;

        const commit = commitAction
          ? yield* Ref.set(currentPhase, Option.some("commit")).pipe(
              Effect.flatMap(() =>
                runCommitStep(
                  modelSelection,
                  input.cwd,
                  commitAction,
                  currentBranch,
                  commitMessageForStep,
                  preResolvedCommitSuggestion,
                  input.filePaths,
                  options?.progressReporter,
                  input.actionId,
                  input.executionTargetId,
                  options?.successfulModelSelection,
                ),
              ),
            )
          : { status: "skipped_not_requested" as const };

        const push = wantsPush
          ? yield* progress
              .emit({
                kind: "phase_started",
                phase: "push",
                label: "Pushing...",
              })
              .pipe(
                Effect.tap(() => Ref.set(currentPhase, Option.some("push"))),
                Effect.flatMap(() =>
                  gitCore.pushCurrentBranch(
                    input.cwd,
                    currentBranch,
                    input.executionTargetId,
                    gitMutationOperationId(input.actionId, "push"),
                  ),
                ),
              )
          : { status: "skipped_not_requested" as const };

        const pr = wantsPr
          ? yield* progress
              .emit({
                kind: "phase_started",
                phase: "pr",
                label: "Preparing PR...",
              })
              .pipe(
                Effect.tap(() => Ref.set(currentPhase, Option.some("pr"))),
                Effect.flatMap(() =>
                  runPrStep(
                    modelSelection,
                    input.cwd,
                    currentBranch,
                    progress.emit,
                    options?.successfulModelSelection,
                  ),
                ),
              )
          : { status: "skipped_not_requested" as const };

        const toast = yield* buildCompletionToast(
          input.cwd,
          {
            action: input.action,
            branch: branchStep,
            commit,
            push,
            pr,
          },
          input.executionTargetId,
        );

        const result = {
          action: input.action,
          branch: branchStep,
          commit,
          push,
          pr,
          toast,
        };
        yield* progress.emit({
          kind: "action_finished",
          result,
        });
        return result;
      });

      const target = input.executionTargetId;
      const composition = getConfiguredRemoteAgentComposition();
      const binding =
        target &&
        !isLocalExecutionTarget(target) &&
        isRemoteAgentExecutionTarget(target) &&
        (composition?.managed ?? composition !== null)
          ? yield* Effect.tryPromise({
              try: () => reserveRemoteAgentGitAction(target, input.actionId, input),
              catch: (cause) =>
                gitManagerError(
                  "runStackedAction",
                  "Remote Git action continuity is unavailable.",
                  cause,
                ),
            })
          : undefined;
      const action =
        binding && target
          ? runAction().pipe(
              Effect.provideService(RemoteAgentGitActionBinding, binding),
              Effect.tap(() => completeRemoteAgentGitAction(target, input.actionId)),
            )
          : runAction();
      return yield* action.pipe(
        Effect.ensuring(invalidateStatus(input.cwd)),
        Effect.tapError((error) =>
          Effect.flatMap(Ref.get(currentPhase), (phase) =>
            progress.emit({
              kind: "action_failed",
              phase: Option.getOrNull(phase),
              message: error.message,
            }),
          ),
        ),
      );
    },
  );

  return { runStackedAction };
}
