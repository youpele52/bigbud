import { isReadOnlyProviderThread } from "@bigbud/shared/providerLifecycle";

import { useThreadRemoteTarget } from "../../../../hooks/useThreadRemoteTarget";
import { useRemoteAccessStore } from "../../../../stores/remoteAccess/remoteAccess.store";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";

/** The main chat accepts input: the composer and the timeline question card share this gate. */
export function useMainComposerAvailable(base: ChatViewBaseState): boolean {
  const activeThread = base.activeThread;
  const remoteTarget = useThreadRemoteTarget(base.threadId, activeThread?.projectId);
  // A workspace the user disconnected keeps its threads read-only until it reconnects (Q2).
  const remoteDisconnected = useRemoteAccessStore((state) =>
    remoteTarget
      ? state.disconnectedExecutionTargetIds[remoteTarget.executionTargetId] === true
      : false,
  );
  if (!activeThread) return false;
  return !(base.isServerThread && (isReadOnlyProviderThread(activeThread) || remoteDisconnected));
}
