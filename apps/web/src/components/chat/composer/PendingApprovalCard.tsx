import type { ApprovalRequestId, ProviderApprovalDecision } from "@bigbud/contracts";
import { describePendingApproval } from "@bigbud/ui/pendingApprovalCopy";
import { useEffect, useState } from "react";

import type { PendingApproval } from "../../../logic/session";
import {
  PendingRequestCard,
  PendingRequestCardBody,
  PendingRequestCardFooter,
} from "../common/PendingRequestCard";
import { PendingApprovalActions } from "./PendingApprovalActions";
import { PendingApprovalRequestedAction } from "./PendingApprovalRequestedAction";
import { useAutoApproveCountdown } from "./useAutoApproveCountdown";

interface PendingApprovalCardProps {
  readonly approval: PendingApproval;
  readonly pendingCount: number;
  readonly isResponding: boolean;
  readonly onRespondToApproval: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<void>;
}

/** A provider permission request as a chat card; answering never needs a dialog. */
export function PendingApprovalCard({
  approval,
  pendingCount,
  isResponding,
  onRespondToApproval,
}: PendingApprovalCardProps) {
  const { requestId, autoApproveAfterMs } = approval;
  const { summary, description } = describePendingApproval(approval);
  const action = approval.executionIntent?.content ?? approval.detail;
  const secondsRemaining = useAutoApproveCountdown({
    requestId,
    createdAt: approval.createdAt,
    autoApproveAfterMs,
  });
  // Filled after mount so screen readers hear it. Keyed by request so the next request in the
  // queue inserts a fresh node and is announced even when its summary text is identical.
  const [announcement, setAnnouncement] = useState<{ requestId: string; text: string } | null>(
    null,
  );
  useEffect(() => {
    setAnnouncement({ requestId, text: `Permission needed: ${summary}` });
  }, [requestId, summary]);

  return (
    <PendingRequestCard
      data-pending-approval-card
      aria-label="Permission request from the agent"
      title="Permission needed"
      className="relative"
      headerEnd={
        pendingCount > 1 ? (
          <span className="text-xs font-normal text-muted-foreground">1 of {pendingCount}</span>
        ) : null
      }
    >
      <PendingRequestCardBody>
        <p aria-live="polite" className="sr-only">
          {announcement?.requestId === requestId ? (
            <span key={requestId}>{announcement.text}</span>
          ) : null}
        </p>
        <p className="break-words text-sm font-medium text-foreground">{summary}</p>
        <p className="text-xs text-muted-foreground">{description}</p>
        {secondsRemaining !== null ? (
          <p className="mt-2 text-xs text-foreground">
            {secondsRemaining > 0
              ? `Auto-approves in ${secondsRemaining}s unless you respond first.`
              : "Auto-approving…"}
          </p>
        ) : null}
        {action ? (
          // Keyed so a new request starts collapsed and at the top of its own action.
          <PendingApprovalRequestedAction key={requestId} action={action} />
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            Review and approve this request to let the agent continue.
          </p>
        )}
        <PendingRequestCardFooter>
          <PendingApprovalActions
            // Fresh buttons per request: focus kept from the previous one must not answer this one.
            key={requestId}
            requestId={requestId}
            isResponding={isResponding}
            sessionApprovalAvailable={approval.sessionApprovalAvailable}
            sessionApprovalLabel={approval.sessionApprovalLabel}
            onRespondToApproval={onRespondToApproval}
          />
        </PendingRequestCardFooter>
      </PendingRequestCardBody>
    </PendingRequestCard>
  );
}
