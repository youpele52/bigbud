import {
  BUILT_IN_CHATS_PROJECT_ID,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type ThreadId,
} from "@bigbud/contracts";
import { newThreadId } from "../lib/utils";
import { resolveNewThreadModes } from "../models/provider/providerModeDefaults.models";
import { useComposerDraftStore } from "../stores/composer";
import { registerDraftOwnership } from "../stores/ownership/ownershipLedger";
import {
  initializeOwnershipFromComposer,
  reconcileComposerFromOwnershipLedger,
} from "../stores/ownership/ownershipLedger.reconcile";

/** Keep any uncertain project-bound draft intact while opening a separate Chats draft. */
export async function startIndependentStartupDraft(input: {
  isCurrent: () => boolean;
  navigate: (threadId: ThreadId) => Promise<unknown>;
}): Promise<void> {
  await initializeOwnershipFromComposer({ scope: "main" });
  if (!input.isCurrent()) return;
  const threadId = newThreadId();
  const defaults = resolveNewThreadModes(
    useComposerDraftStore.getState().stickyActiveProvider,
    threadId,
  );
  await registerDraftOwnership({
    scope: "main",
    threadId,
    bindProject: false,
    assertCurrent: () => {
      if (!input.isCurrent()) throw new Error("Startup navigation was superseded.");
    },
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
  if (!input.isCurrent()) return;
  useComposerDraftStore.getState().applyStickyState(threadId);
  await input.navigate(threadId);
}
