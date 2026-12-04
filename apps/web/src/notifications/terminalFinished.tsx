import { readNativeApi } from "../rpc/nativeApi";
import { ThreadId } from "@bigbud/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { toastManager } from "../components/ui/toast";
import { terminalAgentName } from "../components/terminal/terminalAgentIcons";
import { useSettings } from "../hooks/useSettings";
import { useStore } from "../stores/main";
import { terminalEventBufferKey, useTerminalStateStore } from "../stores/terminal";
import { showSystemThreadNotification } from "./systemNotification";
import {
  buildTerminalFinishedCopy,
  terminalFinishedNotificationKey,
} from "./terminalFinished.logic";
import { onTerminalWorkActivity } from "./terminalWorkEvents";
import {
  navigateToTerminalFinished,
  terminalFinishedPaneTarget,
} from "./terminalFinished.navigation";

/**
 * Toast and desktop notification for finished terminal work, following task completions: the
 * toast honours "task completion toasts", the OS notification honours "system task completion
 * notifications" and only fires while the app is hidden. The server raises an item only when no
 * client views that pane, so a viewed pane never notifies.
 */
export function TerminalFinishedNotifications() {
  const settings = useSettings();
  const navigate = useNavigate();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => {
    const notified = new Set<string>();
    return onTerminalWorkActivity((item) => {
      const finished = item.finished;
      if (!finished) return;
      const key = terminalFinishedNotificationKey(item.threadId, finished);
      if (notified.has(key)) return;
      notified.add(key);
      if (notified.size > 256) notified.delete(notified.values().next().value!);
      const threadId = ThreadId.makeUnsafe(item.threadId);
      const threadTitle = useStore.getState().sidebarThreadsById[item.threadId]?.title;
      const terminalState = useTerminalStateStore.getState();
      const paneLabel =
        terminalState.terminalLabelOverridesByThreadId[threadId]?.[finished.terminalId];
      const provider =
        terminalState.terminalAgentProviderByKey[
          terminalEventBufferKey(threadId, finished.terminalId)
        ];
      const providerName = provider ? terminalAgentName(provider) : undefined;
      const copy = buildTerminalFinishedCopy(finished, threadTitle, paneLabel, providerName);
      const target = terminalFinishedPaneTarget(finished);
      const current = settingsRef.current;
      if (current.enableTaskCompletionToasts) {
        toastManager.add({
          type: copy.type,
          title: copy.title,
          description: copy.body,
          data: { threadId: ThreadId.makeUnsafe(item.threadId), hideOnActiveThread: false },
          actionProps: {
            children: "View",
            onClick: () => {
              const terminal = readNativeApi()?.terminal;
              const snapshot = terminal?.snapshot;
              void navigateToTerminalFinished({
                threadId: item.threadId,
                ...(target ? { target } : {}),
                ...(snapshot
                  ? {
                      readSnapshot: (thread, pane) =>
                        snapshot({ threadId: thread, terminalId: pane }),
                    }
                  : {}),
                hydrateSnapshot: (value) =>
                  useTerminalStateStore.getState().hydrateTerminalAgentFromSnapshot(value),
                navigate: (threadId) =>
                  navigateRef.current({ to: "/$threadId", params: { threadId } }),
                readState: () => useTerminalStateStore.getState(),
              }).catch(() => undefined);
            },
          },
        });
      }
      if (document.hidden && current.enableSystemTaskCompletionNotifications) {
        void showSystemThreadNotification(
          { title: copy.title, body: copy.body, threadId: item.threadId },
          navigateRef.current,
        );
      }
    });
  }, []);

  return null;
}
