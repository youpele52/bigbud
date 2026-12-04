import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { useEffect } from "react";

import { toastManager } from "../components/ui/toast.manager";
import { onTerminalWorkActivity, onTerminalWorkResubscribe } from "./terminalWorkEvents";
import { TerminalAgentStatusNotifier } from "./terminalAgentStatus.logic";

/** Approval and error notices for verified structured terminal-agent state transitions. */
export function TerminalAgentStatusNotifications() {
  useEffect(() => {
    const notifier = new TerminalAgentStatusNotifier({
      add: ({ threadId, ...toast }) =>
        toastManager.add({
          ...toast,
          timeout: toast.type === "warning" ? 0 : 8_000,
          data: { threadId: ThreadId.makeUnsafe(threadId), hideOnActiveThread: false },
        }),
      update: (id, { threadId, ...toast }) =>
        toastManager.update(id, {
          ...toast,
          timeout: 0,
          data: { threadId: ThreadId.makeUnsafe(threadId), hideOnActiveThread: false },
        }),
      close: (id) => toastManager.close(id),
    });
    const unsubscribeWork = onTerminalWorkActivity((item) => notifier.apply(item));
    const unsubscribeResubscribe = onTerminalWorkResubscribe((phase) =>
      phase === "start" ? notifier.resubscribe() : notifier.finishReplay(),
    );
    return () => {
      unsubscribeWork();
      unsubscribeResubscribe();
      notifier.dispose();
    };
  }, []);

  return null;
}
