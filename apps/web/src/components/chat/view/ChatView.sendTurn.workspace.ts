import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import type { WorktreeInventory } from "@bigbud/contracts/workspace/worktrees.ts";

interface WorkspaceThreadState {
  readonly worktreePath: string | null;
  readonly workspaceExecutionTargetId?: string | null;
  readonly messages: readonly { readonly role: string }[];
}

interface WorkspaceProjectState {
  readonly cwd: string | null;
  readonly workspaceExecutionTargetId?: string | null;
  readonly executionTargetId?: string | null;
}

export async function nextTurnWorkspaceSendIssue(input: {
  readonly selected: NextTurnWorkspace;
  readonly thread: WorkspaceThreadState;
  readonly project: WorkspaceProjectState;
  readonly provider: string;
  readonly listInventory: (
    cwd: string,
    executionTargetId: string,
    selectedPath?: string,
  ) => Promise<WorktreeInventory>;
}): Promise<string | null> {
  if (input.selected.executionTargetId !== "local") {
    return "This worktree selection is not supported on a remote execution target. Nothing was run locally.";
  }
  const target =
    input.thread.workspaceExecutionTargetId ??
    input.project.workspaceExecutionTargetId ??
    input.project.executionTargetId ??
    "local";
  if (target !== "local") {
    return "Next-turn worktree selection is not supported on this remote execution target.";
  }
  if (!input.project.cwd) {
    return "The chat project has no local workspace root. Your draft is unchanged.";
  }
  let inventory: WorktreeInventory;
  try {
    inventory = await input.listInventory(
      input.project.cwd,
      target,
      input.thread.worktreePath ?? undefined,
    );
  } catch {
    return "Could not refresh worktrees. Your draft is unchanged; refresh and select again.";
  }
  if (!inventory.local) {
    return "This workspace is remote or unsupported. No local fallback was attempted.";
  }
  const entry = inventory.entries.find((candidate) => candidate.path === input.selected.cwd);
  if (
    !entry?.identity ||
    entry.identity !== input.selected.identity ||
    entry.name !== input.selected.name ||
    entry.branch !== input.selected.branch ||
    inventory.repository !== input.selected.repository ||
    entry.bare ||
    entry.locked !== null ||
    entry.prunable !== null
  ) {
    return "The selected worktree changed. Your draft is unchanged; refresh and select it again.";
  }
  const currentCwd = input.thread.worktreePath
    ? (inventory.selectedPath ?? input.thread.worktreePath)
    : inventory.checkoutPath;
  const nativeResumeBound = ["opencode", "opencodeV2", "muse"].includes(input.provider);
  if (
    currentCwd !== input.selected.cwd &&
    nativeResumeBound &&
    input.thread.messages.some((message) => message.role === "user")
  ) {
    return "This provider keeps native history at the current workspace. Your draft and selection are saved; start a new chat for the selected worktree.";
  }
  return null;
}
