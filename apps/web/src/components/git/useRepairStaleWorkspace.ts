import { useEffect } from "react";
import type { ThreadId } from "@bigbud/contracts";
import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import type { WorktreeInventory } from "@bigbud/contracts/workspace/worktrees.ts";
import type { WorktreeBinding } from "@bigbud/contracts/workspace/worktreeBinding.ts";
import { useComposerDraftStore } from "../../stores/composer";
import { liveMainWorkspace } from "../chat/view/ChatView.sendTurn.workspace";

export function useRepairStaleWorkspace(input: {
  readonly threadId: ThreadId;
  readonly activeThreadId: ThreadId | undefined;
  readonly selected?: NextTurnWorkspace | undefined;
  readonly legacyPath: string | null;
  readonly binding?: WorktreeBinding | undefined;
  readonly inventory: WorktreeInventory | undefined;
}) {
  const { threadId, activeThreadId, selected, legacyPath, binding, inventory } = input;
  useEffect(() => {
    const stalePath = selected?.cwd ?? legacyPath;
    if (!activeThreadId || !stalePath || !inventory?.local) return;
    if (selected && selected.repository !== inventory.repository) return;
    if (binding && binding.repository !== inventory.repository) return;
    const entry = inventory.entries.find((candidate) => candidate.path === stalePath);
    const confirmedMissing =
      inventory.selectedPath === stalePath && inventory.selectedPathMissing === true;
    if (entry && !confirmedMissing && selected) {
      if (!entry.identity || entry.identity !== selected.identity) return;
      if (entry.branch !== selected.branch || entry.name !== selected.name)
        useComposerDraftStore.getState().setNextTurnWorkspace(threadId, {
          ...selected,
          branch: entry.branch,
          name: entry.name,
        });
      return;
    }
    if (entry && !confirmedMissing) return;
    if (!confirmedMissing) return;
    const mainWorkspace = liveMainWorkspace(inventory);
    if (!mainWorkspace) return;
    useComposerDraftStore.getState().setNextTurnWorkspace(threadId, mainWorkspace);
  }, [activeThreadId, binding, inventory, legacyPath, selected, threadId]);
}
