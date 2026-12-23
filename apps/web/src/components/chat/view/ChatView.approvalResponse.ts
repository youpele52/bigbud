import type { ApprovalRequestId, ProviderApprovalDecision, ThreadId } from "@bigbud/contracts";
import { newCommandId } from "~/lib/utils";
import { readNativeApi } from "../../../rpc/nativeApi";

const APPROVAL_RESPONSE_TIMEOUT_MS = 15_000;
const inFlight = new Map<string, Promise<void>>();

const responseKey = (threadId: ThreadId, requestId: ApprovalRequestId) =>
  `${threadId}:${requestId}`;

export function isApprovalResponseInFlight(
  threadId: ThreadId,
  requestId: ApprovalRequestId,
): boolean {
  return inFlight.has(responseKey(threadId, requestId));
}

/**
 * The one path that answers a permission request. A request already being
 * answered is not sent twice. Failures land on the thread error.
 */
export function respondToApproval({
  threadId,
  requestId,
  decision,
  setThreadError,
}: {
  threadId: ThreadId;
  requestId: ApprovalRequestId;
  decision: ProviderApprovalDecision;
  setThreadError: (threadId: ThreadId, error: string) => void;
}): Promise<void> {
  const api = readNativeApi();
  if (!api) return Promise.resolve();
  const key = responseKey(threadId, requestId);
  const pending = inFlight.get(key);
  if (pending) return pending;

  const response = Promise.race([
    api.orchestration.dispatchCommand({
      type: "thread.approval.respond",
      commandId: newCommandId(),
      threadId,
      requestId,
      decision,
      createdAt: new Date().toISOString(),
    }),
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("Approval response timed out. Please try again.")),
        APPROVAL_RESPONSE_TIMEOUT_MS,
      ),
    ),
  ])
    .then(
      () => undefined,
      (err: unknown) => {
        setThreadError(
          threadId,
          err instanceof Error ? err.message : "Failed to submit approval decision.",
        );
      },
    )
    .finally(() => inFlight.delete(key));
  inFlight.set(key, response);
  return response;
}
