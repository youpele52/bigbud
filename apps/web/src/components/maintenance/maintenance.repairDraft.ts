import {
  BUILT_IN_CHATS_PROJECT_ID,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  ThreadId,
} from "@bigbud/contracts";
import type { MaintenanceRepairDraft } from "@bigbud/contracts/server/maintenance.ts";

import { resolveNewThreadModes } from "~/models/provider/providerModeDefaults.models";
import { useComposerDraftStore } from "~/stores/composer";
import { useStore } from "~/stores/main";
import { registerDraftOwnership } from "~/stores/ownership/ownershipLedger";
import {
  initializeOwnershipFromComposer,
  reconcileComposerFromOwnershipLedger,
} from "~/stores/ownership/ownershipLedger.reconcile";

function threadExists(threadId: ThreadId): boolean {
  const state = useStore.getState();
  return (
    state.sidebarThreadsById[threadId] !== undefined ||
    state.threads.some((thread) => thread.id === threadId)
  );
}

/**
 * Makes sure the incident's repair draft exists and returns its thread. The draft is separate from
 * every other draft, and one the user already has is opened as it is. Nothing is sent.
 */
export async function prepareRepairDraft(draft: MaintenanceRepairDraft): Promise<ThreadId> {
  const threadId = ThreadId.make(draft.threadId);
  if (threadExists(threadId)) return threadId;

  await initializeOwnershipFromComposer({ scope: "main" });
  if (!useComposerDraftStore.getState().getDraftThread(threadId)) {
    const defaults = resolveNewThreadModes(
      draft.modelSelection?.provider ?? useComposerDraftStore.getState().stickyActiveProvider,
      threadId,
    );
    await registerDraftOwnership({
      scope: "main",
      threadId,
      bindProject: false,
      draft: {
        projectId: BUILT_IN_CHATS_PROJECT_ID,
        createdAt: new Date().toISOString(),
        runtimeMode: defaults?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
        interactionMode: defaults?.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
        branch: null,
        worktreePath: null,
        envMode: "local",
      },
    });
    reconcileComposerFromOwnershipLedger("main");
  }

  // Stored composer content may hold the user's edits, so never write over it.
  const composer = useComposerDraftStore.getState();
  if (composer.draftsByThreadId[threadId] === undefined) {
    composer.setPrompt(threadId, draft.prompt);
    if (draft.modelSelection) composer.setModelSelection(threadId, draft.modelSelection);
  }
  return threadId;
}
