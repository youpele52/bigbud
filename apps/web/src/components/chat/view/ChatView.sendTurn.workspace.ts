import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import type { WorktreeEntry, WorktreeInventory } from "@bigbud/contracts/workspace/worktrees.ts";

interface WorkspaceThreadState {
  readonly worktreePath: string | null;
  readonly worktreeBinding?: { readonly identity: string; readonly repository: string } | undefined;
  readonly workspaceExecutionTargetId?: string | null;
  readonly messages: readonly { readonly role: string }[];
}

interface WorkspaceProjectState {
  readonly cwd: string | null;
  readonly workspaceExecutionTargetId?: string | null;
  readonly executionTargetId?: string | null;
}

interface ResolveWorkspaceInput {
  readonly selected?: NextTurnWorkspace | undefined;
  readonly thread: WorkspaceThreadState;
  readonly project: WorkspaceProjectState;
  readonly listInventory: (
    cwd: string,
    executionTargetId: string,
    selectedPath?: string,
  ) => Promise<WorktreeInventory>;
}

export type SendWorkspaceResolution =
  | { readonly issue: string; readonly workspace?: never; readonly recovered: false }
  | {
      readonly issue: null;
      readonly workspace: NextTurnWorkspace | undefined;
      readonly recovered: boolean;
    };

export function liveMainWorkspace(inventory: WorktreeInventory): NextTurnWorkspace | null {
  const main = inventory.entries.find((entry) => entry.main);
  if (!main?.identity || main.bare || main.locked !== null || main.prunable !== null) return null;
  return {
    cwd: main.path,
    name: main.name,
    branch: main.branch,
    repository: inventory.repository,
    identity: main.identity,
    executionTargetId: "local",
  };
}

function isConfirmedMissing(inventory: WorktreeInventory, selectedPath: string): boolean {
  return inventory.selectedPath === selectedPath && inventory.selectedPathMissing === true;
}

function isVerifiedEntry(
  entry: WorktreeEntry | undefined,
): entry is WorktreeEntry & { identity: string } {
  return Boolean(
    entry?.identity && !entry.bare && entry.locked === null && entry.prunable === null,
  );
}

export async function resolveNextTurnWorkspaceForSend(
  input: ResolveWorkspaceInput,
): Promise<SendWorkspaceResolution> {
  const { selected, thread, project } = input;
  const selectedPath = selected?.cwd ?? thread.worktreePath ?? undefined;
  if (!selectedPath) return { issue: null, workspace: undefined, recovered: false };
  if (selected && selected.executionTargetId !== "local")
    return {
      issue:
        "This worktree selection is not supported on a remote execution target. Nothing was run locally.",
      recovered: false,
    };
  const target =
    thread.workspaceExecutionTargetId ??
    project.workspaceExecutionTargetId ??
    project.executionTargetId ??
    "local";
  if (target !== "local")
    return selected
      ? {
          issue: "Next-turn worktree selection is not supported on this remote execution target.",
          recovered: false,
        }
      : { issue: null, workspace: undefined, recovered: false };
  if (!project.cwd)
    return {
      issue: "The chat project has no local workspace root. Your draft is unchanged.",
      recovered: false,
    };

  let inventory: WorktreeInventory;
  try {
    inventory = await input.listInventory(project.cwd, target, selectedPath);
  } catch {
    return {
      issue: "Could not refresh worktrees. Your draft is unchanged; refresh and select again.",
      recovered: false,
    };
  }
  if (!inventory.local)
    return {
      issue: "This workspace is remote or unsupported. No local fallback was attempted.",
      recovered: false,
    };

  const liveEntry = inventory.entries.find((candidate) => candidate.path === selectedPath);
  const confirmedMissing = isConfirmedMissing(inventory, selectedPath);
  if (selected && selected.repository !== inventory.repository)
    return {
      issue: "The selected worktree belongs to a different repository. Your draft is unchanged.",
      recovered: false,
    };
  if (thread.worktreeBinding && thread.worktreeBinding.repository !== inventory.repository)
    return {
      issue: "The chat workspace belongs to a different repository. Your draft is unchanged.",
      recovered: false,
    };

  if (liveEntry && !confirmedMissing) {
    if (
      !isVerifiedEntry(liveEntry) ||
      (selected && liveEntry.identity !== selected.identity) ||
      (thread.worktreeBinding && thread.worktreeBinding.identity !== liveEntry.identity)
    )
      return {
        issue:
          "The selected worktree identity changed. Your draft is unchanged; refresh before sending.",
        recovered: false,
      };
    if (selected)
      return {
        issue: null,
        workspace: {
          ...selected,
          name: liveEntry.name,
          branch: liveEntry.branch,
        },
        recovered: false,
      };
    return { issue: null, workspace: undefined, recovered: false };
  }

  if (!confirmedMissing)
    return {
      issue:
        "The selected worktree could not be verified as missing. Your draft is unchanged; refresh before sending.",
      recovered: false,
    };
  const workspace = liveMainWorkspace(inventory);
  if (!workspace)
    return {
      issue:
        "The selected worktree is unavailable and the project's main checkout could not be verified. Your draft is unchanged.",
      recovered: false,
    };
  return { issue: null, workspace, recovered: true };
}
