import { ComposerPendingApprovalActions } from "../../composer/ComposerPendingApprovalActions";
import { type ChatViewRuntimeState } from "./chat-view-runtime.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

export function ChatViewComposerApprovalActions({
  thread,
  runtime,
}: {
  thread: ChatViewThreadDerivedState;
  runtime: ChatViewRuntimeState;
}) {
  const approval = thread.activePendingApproval;
  if (!approval) return null;
  return (
    <div className="flex items-center justify-end gap-2 px-2.5 pb-2.5 sm:px-3 sm:pb-3">
      <ComposerPendingApprovalActions
        requestId={approval.requestId}
        isResponding={runtime.turnActions.respondingRequestIds.includes(approval.requestId)}
        sessionApprovalAvailable={approval.sessionApprovalAvailable}
        sessionApprovalLabel={approval.sessionApprovalLabel}
        onRespondToApproval={runtime.turnActions.onRespondToApproval}
      />
    </div>
  );
}
