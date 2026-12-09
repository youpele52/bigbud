import { createHash } from "node:crypto";
import path from "node:path";

import { Encoding } from "effect";
import { CheckpointRef, ProjectId, type ThreadId } from "@bigbud/contracts";
import { BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts/constants/project.constant.ts";

export const CHECKPOINT_REFS_PREFIX = "refs/bigbud/checkpoints";
export const PATH_CHECKPOINT_REFS_PREFIX = "refs/bigbud/path-checkpoints";
export const LEGACY_CHECKPOINT_REFS_PREFIX = "refs/t3/checkpoints";
export const CHECKPOINT_COMMIT_MESSAGE_PREFIX = "bigbud checkpoint";

function checkpointRefForThreadTurnWithPrefix(
  threadId: ThreadId,
  turnCount: number,
  prefix: string,
): CheckpointRef {
  return CheckpointRef.makeUnsafe(
    `${prefix}/${Encoding.encodeBase64Url(threadId)}/turn/${turnCount}`,
  );
}

export function checkpointRefForThreadTurn(threadId: ThreadId, turnCount: number): CheckpointRef {
  return checkpointRefForThreadTurnWithPrefix(threadId, turnCount, CHECKPOINT_REFS_PREFIX);
}

export function workspaceCheckpointRefPrefix(threadId: ThreadId, cwd: string): string {
  const workspaceKey = createHash("sha256").update(path.resolve(cwd)).digest("hex");
  return `${CHECKPOINT_REFS_PREFIX}/${Encoding.encodeBase64Url(threadId)}/workspace/${workspaceKey}`;
}

export function workspaceCheckpointBaselineRef(threadId: ThreadId, cwd: string): CheckpointRef {
  return CheckpointRef.makeUnsafe(`${workspaceCheckpointRefPrefix(threadId, cwd)}/baseline`);
}

export function workspaceCheckpointRefForThreadTurn(
  threadId: ThreadId,
  cwd: string,
  turnCount: number,
): CheckpointRef {
  return CheckpointRef.makeUnsafe(
    `${workspaceCheckpointRefPrefix(threadId, cwd)}/turn/${turnCount}`,
  );
}

export function isWorkspaceCheckpointRef(checkpointRef: CheckpointRef): boolean {
  return String(checkpointRef).includes("/workspace/");
}

export function isWorkspaceCheckpointRefForCwd(
  threadId: ThreadId,
  cwd: string,
  checkpointRef: CheckpointRef,
): boolean {
  return String(checkpointRef).startsWith(`${workspaceCheckpointRefPrefix(threadId, cwd)}/`);
}

export function pathCheckpointRefForThreadPath(
  threadId: ThreadId,
  workspacePath: string,
): CheckpointRef {
  return CheckpointRef.makeUnsafe(
    `${PATH_CHECKPOINT_REFS_PREFIX}/${Encoding.encodeBase64Url(threadId)}/${Encoding.encodeBase64Url(workspacePath)}`,
  );
}

/** Validates a portable, workspace-relative Git pathspec target. */
export function isValidWorkspaceRelativePath(workspacePath: string): boolean {
  if (workspacePath.length === 0 || workspacePath === ".") return false;
  if (workspacePath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(workspacePath)) return false;
  const segments = workspacePath.replaceAll("\\", "/").split("/");
  return segments.every(
    (segment) => segment.length > 0 && segment !== "." && segment !== ".." && segment !== ".git",
  );
}

export function legacyCheckpointRefForThreadTurn(
  threadId: ThreadId,
  turnCount: number,
): CheckpointRef {
  return checkpointRefForThreadTurnWithPrefix(threadId, turnCount, LEGACY_CHECKPOINT_REFS_PREFIX);
}

export function checkpointRefCandidates(
  checkpointRef: CheckpointRef,
): ReadonlyArray<CheckpointRef> {
  const checkpointRefString = String(checkpointRef);

  if (checkpointRefString.startsWith(`${CHECKPOINT_REFS_PREFIX}/`)) {
    return [
      checkpointRef,
      CheckpointRef.makeUnsafe(
        checkpointRefString.replace(CHECKPOINT_REFS_PREFIX, LEGACY_CHECKPOINT_REFS_PREFIX),
      ),
    ];
  }

  if (checkpointRefString.startsWith(`${LEGACY_CHECKPOINT_REFS_PREFIX}/`)) {
    return [
      checkpointRef,
      CheckpointRef.makeUnsafe(
        checkpointRefString.replace(LEGACY_CHECKPOINT_REFS_PREFIX, CHECKPOINT_REFS_PREFIX),
      ),
    ];
  }

  return [checkpointRef];
}

export function resolveThreadWorkspaceCwd(input: {
  readonly thread: {
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
  };
  readonly projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly workspaceRoot: string | null;
  }>;
  readonly defaultChatCwd?: string;
}): string | undefined {
  const worktreeCwd = input.thread.worktreePath ?? undefined;
  if (worktreeCwd) {
    return worktreeCwd;
  }

  const project = input.projects.find((project) => project.id === input.thread.projectId);
  // Only intentional folderless Chats may use the configured default, never a missing project.
  if (project?.id === BUILT_IN_CHATS_PROJECT_ID && project.workspaceRoot === null)
    return input.defaultChatCwd;
  return project?.workspaceRoot ?? undefined;
}
