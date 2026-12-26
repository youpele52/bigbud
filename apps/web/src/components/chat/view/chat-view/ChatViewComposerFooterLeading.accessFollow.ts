import { useCallback, useMemo } from "react";

import { toastManager } from "~/components/ui/toast";
import { dispatchCommandWithOutcomeRecovery } from "~/lib/orchestrationCommandRecovery";
import { newCommandId } from "~/lib/utils";
import { readNativeApi } from "~/rpc/nativeApi";
import { useComposerDraftStore } from "~/stores/composer/composer.store";
import type { Thread } from "../../../../models/types/app.types";
import type { ComposerAccessFollowState } from "../../common/ComposerAccessFollowParent.context";
import { pinnedAccessAwaitsSend } from "./chat-view-runtime.providerModes.access";

/**
 * The composer's parent-access row for a server child thread; null hides it.
 * `pinnedRuntimeMode` is the access level the composer draft pinned, if any.
 */
export function useComposerAccessFollow(
  serverThread:
    | Pick<
        Thread,
        "id" | "parentThread" | "accessFollowsParent" | "pendingSelection" | "runtimeMode"
      >
    | undefined,
  pinnedRuntimeMode?: Thread["runtimeMode"] | null,
): ComposerAccessFollowState | null {
  const threadId = serverThread?.id;
  const hasParent = serverThread?.parentThread !== undefined;
  const following = serverThread?.accessFollowsParent !== false;
  const applying = !!serverThread?.pendingSelection;
  const appliesOnNextSend =
    !!serverThread && pinnedAccessAwaitsSend(serverThread, pinnedRuntimeMode);
  const onFollowParent = useCallback(() => {
    const api = readNativeApi();
    if (!api || !threadId) return;
    void dispatchCommandWithOutcomeRecovery(api, {
      type: "thread.access.follow-parent",
      commandId: newCommandId(),
      threadId,
      createdAt: new Date().toISOString(),
    })
      // The composer follows the server's access again instead of a level pinned earlier.
      .then(() => useComposerDraftStore.getState().setRuntimeMode(threadId, null))
      .catch((error) =>
        toastManager.add({
          type: "warning",
          title: "Permissions did not follow the parent",
          description: error instanceof Error ? error.message : "Try again.",
        }),
      );
  }, [threadId]);
  return useMemo(
    () =>
      threadId && hasParent
        ? { following, appliesOnNextSend, disabled: applying, onFollowParent }
        : null,
    [threadId, hasParent, following, appliesOnNextSend, applying, onFollowParent],
  );
}
