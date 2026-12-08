import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import type { OrchestrationProject, OrchestrationThread } from "@bigbud/contracts";
import { Effect } from "effect";
import { ProviderValidationError } from "../../provider/Errors.ts";
import type { GitCoreShape } from "../../git/Services/GitCore.ts";
import { makeWorktreeInventory } from "../../git/Layers/WorktreeInventory.ts";
import { isLocalExecutionTarget } from "../../executionTargets.ts";

export function sameVerifiedDispatchWorkspace(
  left: NextTurnWorkspace | null | undefined,
  right: NextTurnWorkspace | null | undefined,
): boolean {
  return (
    left?.cwd === right?.cwd &&
    left?.name === right?.name &&
    left?.branch === right?.branch &&
    left?.repository === right?.repository &&
    left?.identity === right?.identity &&
    left?.executionTargetId === right?.executionTargetId
  );
}

function invalidWorkspace(issue: string) {
  return new ProviderValidationError({
    operation: "ProviderCommandReactor.sendTurnForThread",
    issue,
  });
}

export function workspaceChangeRefusal(input: {
  readonly provider: string;
  readonly previousCwd: string | undefined;
  readonly nextCwd: string;
  readonly priorUserTurns: number;
  readonly hasResumeCursor: boolean;
  readonly hasUnverifiedSessionCwd?: boolean;
}): string | undefined {
  if (input.hasUnverifiedSessionCwd)
    return "The provider session's execution directory cannot be verified. Your selection is saved, but moving this chat is unsafe; start a new chat for the selected worktree.";
  if (input.previousCwd === input.nextCwd) return undefined;
  const nativeResumeBound =
    input.hasResumeCursor || ["opencode", "opencodeV2", "muse"].includes(input.provider);
  return nativeResumeBound && (input.priorUserTurns > 0 || input.hasResumeCursor)
    ? "This provider has native history bound to its original workspace. The selection is saved, but moving this chat would make resume unsafe; start a new chat for that worktree."
    : undefined;
}

export function resolveDispatchWorkspace(input: {
  readonly git: GitCoreShape;
  readonly thread: OrchestrationThread;
  readonly project: OrchestrationProject | undefined;
  readonly selected: NextTurnWorkspace | undefined;
}) {
  return Effect.gen(function* () {
    if (!input.selected && !input.project) return null;
    if (!input.project || input.project.id !== input.thread.projectId || input.project.deletedAt) {
      if (input.selected)
        return yield* invalidWorkspace(
          "The chat project is unavailable. Select a verified workspace again.",
        );
      return null;
    }
    const executionTargetId =
      input.thread.workspaceExecutionTargetId ??
      input.project.workspaceExecutionTargetId ??
      input.project.executionTargetId ??
      "local";
    if (!isLocalExecutionTarget(executionTargetId)) {
      if (input.selected) {
        return yield* invalidWorkspace(
          "Next-turn worktree selection is not supported on this remote execution target. Nothing was run locally.",
        );
      }
      return null;
    }
    const projectRoot = input.project.workspaceRoot;
    if (!projectRoot) {
      if (input.selected)
        return yield* invalidWorkspace("The chat project has no local workspace root.");
      return null;
    }
    const inventory = yield* makeWorktreeInventory(input.git)({
      cwd: projectRoot,
      executionTargetId,
      ...(input.thread.worktreePath ? { selectedPath: input.thread.worktreePath } : {}),
    }).pipe(
      Effect.catch(() =>
        input.selected
          ? Effect.fail(
              invalidWorkspace("Could not verify the project worktrees. Refresh and select again."),
            )
          : Effect.succeed(null),
      ),
    );
    if (!inventory) return null;
    if (!inventory.local) {
      if (input.selected) {
        return yield* invalidWorkspace(
          "The selected worktree target is remote or unsupported. No local fallback was attempted.",
        );
      }
      return null;
    }
    const path = input.selected?.cwd ?? input.thread.worktreePath ?? inventory.checkoutPath;
    const entry = inventory.entries.find((candidate) => candidate.path === path);
    if (
      !entry ||
      !entry.identity ||
      entry.bare ||
      entry.locked !== null ||
      entry.prunable !== null
    ) {
      if (input.selected) {
        return yield* invalidWorkspace(
          "The selected worktree is unavailable. Refresh and select again.",
        );
      }
      return null;
    }
    if (input.selected) {
      const selected = input.selected;
      if (
        selected.executionTargetId !== executionTargetId ||
        selected.repository !== inventory.repository ||
        selected.identity !== entry.identity ||
        selected.name !== entry.name ||
        selected.branch !== entry.branch
      ) {
        return yield* invalidWorkspace(
          "The selected worktree identity, name, branch, or execution target changed. Refresh and select it again.",
        );
      }
    }
    return {
      cwd: entry.path,
      name: entry.name,
      branch: entry.branch,
      repository: inventory.repository,
      identity: entry.identity,
      executionTargetId,
    } satisfies NextTurnWorkspace;
  });
}
