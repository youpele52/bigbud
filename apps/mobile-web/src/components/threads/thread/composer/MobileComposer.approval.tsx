import { BubbleChatQuestionIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { describePendingApproval } from "@bigbud/ui/pendingApprovalCopy";
import {
  PendingApprovalHeader,
  pendingApprovalSurfaceStyles,
} from "@bigbud/ui/pendingApprovalSurface";
import type { MobilePendingApproval } from "../../../../lib/mobileModels";

export function MobileComposerApproval({ approval }: { readonly approval: MobilePendingApproval }) {
  const copy = describePendingApproval(approval);
  return (
    <div aria-label="Pending approval" className="max-h-48 overflow-y-auto" role="region">
      <PendingApprovalHeader
        summary={copy.summary}
        icon={
          // The amber question icon desktop uses for every pending request.
          <HugeiconsIcon
            aria-hidden="true"
            icon={BubbleChatQuestionIcon}
            size={16}
            className="mt-0.5 shrink-0 text-warning"
          />
        }
      />
      <div className={pendingApprovalSurfaceStyles.body}>
        <p className={pendingApprovalSurfaceStyles.description}>{copy.description}</p>
        {approval.detail ? (
          <pre className={pendingApprovalSurfaceStyles.detail}>{approval.detail}</pre>
        ) : null}
      </div>
    </div>
  );
}
