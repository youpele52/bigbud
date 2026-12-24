/**
 * Keeps composer mode drafts from carrying access the user never chose
 * (child-access-follows-parent plan).
 *
 * A draft made while a turn runs (a Plan toggle, say) used to pin the thread's access at that
 * moment. When a parent then changed a following child's access, sending the draft sent the
 * old level back as an explicit Access change, which reverted the child and unlinked it. Now:
 *
 * - A draft pins access (`composerDraft.runtimeMode`) only when the change alters access.
 * - An unpinned draft is rebased onto the server's current access whenever that changes, so
 *   it only ever carries the user's Chat/Plan and non-access choices.
 *
 * @module chat-view-runtime.providerModes.access
 */
import { useEffect } from "react";
import type {
  HistoricalModelSelection,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { deriveProviderModes, validateProviderModeSelection } from "@bigbud/shared/providerModes";
import { accessSelectionChanged, withAccessEntriesOf } from "@bigbud/shared/threadAccess";

import {
  type ProviderModeDraft,
  useProviderModeDraftStore,
} from "~/stores/composer/providerModeDraft.store";
import { displayedModeSelection } from "../../common/ComposerModeGroups.logic";

type Groups = ReadonlyArray<ServerProviderModeGroup>;

export interface ServerThreadModes {
  readonly modelSelection: HistoricalModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly providerModeSelection?: ProviderModeSelection | null | undefined;
}

const serverSelection = (groups: Groups, thread: ServerThreadModes) =>
  displayedModeSelection(
    groups,
    thread.providerModeSelection ?? null,
    thread.runtimeMode,
    thread.interactionMode,
  );

/** Whether a mode change alters the server thread's access: its level or an access option. */
export function modeChangeAltersAccess(
  groups: Groups,
  thread: ServerThreadModes,
  change: { readonly selection: ProviderModeSelection; readonly runtimeMode: RuntimeMode },
): boolean {
  if (change.runtimeMode !== thread.runtimeMode) return true;
  return accessSelectionChanged(groups, serverSelection(groups, thread), change.selection, {
    before: thread.runtimeMode,
    after: change.runtimeMode,
  });
}

/**
 * Whether a following child's draft pins a level other than the server's. That level applies,
 * and unlinks the child, on the next direct send; prompts queued meanwhile keep the followed
 * access (the server applies it), so the composer says so.
 */
export function pinnedAccessAwaitsSend(
  thread: { readonly runtimeMode: RuntimeMode; readonly accessFollowsParent?: boolean },
  pinnedRuntimeMode: RuntimeMode | null | undefined,
): boolean {
  return (
    thread.accessFollowsParent !== false &&
    pinnedRuntimeMode != null &&
    pinnedRuntimeMode !== thread.runtimeMode
  );
}

/** The draft at the server's current access, or undefined when it already carries it. */
export function draftAtServerAccess(
  groups: Groups,
  draft: ProviderModeDraft,
  thread: ServerThreadModes,
): ProviderModeDraft | undefined {
  if (!modeChangeAltersAccess(groups, thread, draft)) return undefined;
  const selection = withAccessEntriesOf(
    groups,
    draft.selection,
    serverSelection(groups, thread),
    thread.runtimeMode,
  );
  if (validateProviderModeSelection(groups, selection).length > 0) return undefined;
  return { ...draft, selection, ...deriveProviderModes(groups, selection) };
}

/** Rebases an unpinned draft of a server thread onto the thread's current access. */
export function useModeDraftFollowsServerAccess(input: {
  readonly threadId: ThreadId;
  readonly provider: string;
  readonly groups: Groups | undefined;
  readonly serverThread: ServerThreadModes | undefined;
  readonly accessPinned: boolean;
}) {
  const { threadId, provider, groups, serverThread, accessPinned } = input;
  const draft = useProviderModeDraftStore((state) => state.byThreadId[threadId]?.[provider]);
  useEffect(() => {
    if (!draft || accessPinned || !groups?.length || !serverThread) return;
    if (serverThread.modelSelection.provider !== provider) return;
    const rebased = draftAtServerAccess(groups, draft, serverThread);
    if (rebased) useProviderModeDraftStore.getState().setDraft(threadId, rebased);
  }, [draft, accessPinned, groups, serverThread, provider, threadId]);
}
