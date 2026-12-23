import { ApprovalRequestId, type ThreadId } from "@bigbud/contracts";
import type { PermissionRequestTimeoutAction } from "@bigbud/contracts/settings";

import {
  isApprovalResponseInFlight,
  respondToApproval,
} from "../components/chat/view/ChatView.approvalResponse";
import { toastManager } from "../components/ui/toast";

interface ArmedTimeout {
  threadId: ThreadId;
  toastId: string;
  action: Exclude<PermissionRequestTimeoutAction, "wait">;
  /** Toast description without the timeout notice. */
  body: string;
}

/** Answers that permission toasts still owe if they time out. */
export function createPermissionTimeouts() {
  const armed = new Map<string, ArmedTimeout>();

  return {
    arm(requestId: string, timeout: ArmedTimeout): void {
      armed.set(requestId, timeout);
    },

    forget(requestId: string): void {
      armed.delete(requestId);
    },

    /**
     * Opening the requesting thread, or changing the chosen action, cancels the
     * pending answer for good and drops the notice from the toast.
     */
    cancelStale(activeThreadId: ThreadId | null, action: PermissionRequestTimeoutAction): void {
      for (const [requestId, timeout] of armed) {
        if (timeout.threadId !== activeThreadId && timeout.action === action) continue;
        armed.delete(requestId);
        toastManager.update(timeout.toastId, { description: timeout.body });
      }
    },

    fire(
      requestId: string,
      {
        isPending,
        setThreadError,
      }: {
        isPending: boolean;
        setThreadError: (threadId: ThreadId, error: string) => void;
      },
    ): void {
      const timeout = armed.get(requestId);
      if (!timeout) return;
      armed.delete(requestId);
      const { threadId, action } = timeout;
      const approvalRequestId = ApprovalRequestId.make(requestId);
      if (!isPending || isApprovalResponseInFlight(threadId, approvalRequestId)) return;
      void respondToApproval({
        threadId,
        requestId: approvalRequestId,
        decision: action,
        setThreadError,
      });
    },
  };
}
