import { useTimestampFormat } from "~/hooks/useTimestampFormat";
import { formatClock } from "~/utils/timestamp/timestamp.utils";
import type {
  ServerThreadRetentionPreview,
  ThreadRetentionConsentTrigger,
} from "@bigbud/contracts/server/threadRetention";
import { AlertTriangleIcon, ShieldCheckIcon } from "lucide-react";

import {
  formatRetentionBytes,
  formatRetentionCutoff,
  formatRetentionExclusionReason,
  getRetentionMaintenanceMessage,
} from "./ThreadRetentionSettingsSection.logic";

interface ThreadRetentionConfirmationContentProps {
  readonly preview: ServerThreadRetentionPreview | null;
  readonly previewError?: string | null;
  readonly trigger: ThreadRetentionConsentTrigger | null;
}

export function ThreadRetentionConfirmationContent({
  preview,
  previewError,
  trigger,
}: ThreadRetentionConfirmationContentProps) {
  const timestampFormat = useTimestampFormat();
  const cutoff = preview
    ? `${formatClock(preview.cutoffAt, timestampFormat, "date-time")} (inclusive UTC cutoff ${formatRetentionCutoff(preview.cutoffAt)})`
    : null;
  const maintenanceMessage = preview
    ? getRetentionMaintenanceMessage(preview.maintenanceState)
    : null;
  const ageLabel =
    preview?.ageCriterion === "created"
      ? "creation time"
      : "latest user message, or creation when there is no user message";

  return (
    <div className="space-y-3">
      {previewError ? (
        <p role="alert" className="font-medium text-destructive">
          {previewError}
        </p>
      ) : preview ? (
        <>
          {trigger === "policy-change" ? (
            <>
              <p>
                This preview found{" "}
                <strong className="text-foreground">{preview.eligibleCount}</strong> threads
                currently eligible across all projects by {ageLabel} on or before {cutoff}. This
                setting change does not delete anything now; daily checks recheck every safety rule.
              </p>
              <p className="font-medium text-foreground">
                Export or back up anything you need before enabling automatic thread cleanup.
              </p>
            </>
          ) : (
            <p>
              <strong className="text-foreground">{preview.eligibleCount}</strong> threads are
              currently eligible across all projects by {ageLabel} on or before {cutoff}. bigbud
              rechecks each thread before deleting it, so an active or changed thread may be
              skipped.
            </p>
          )}
          {maintenanceMessage ? <p>{maintenanceMessage}</p> : null}
          <div>
            <p className="font-medium text-foreground">Deletion includes</p>
            <p>
              bigbud removes each eligible thread and cleans up verified bigbud-managed local
              resources. Eligible children go first; pinned, newer, or active children survive and
              are detached safely from a deleted parent.
            </p>
          </div>
          <div>
            <p className="flex items-center gap-1.5 font-medium text-foreground">
              <ShieldCheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
              Always preserved
            </p>
            <p>
              Pinned and active threads are never deleted. Your project folders, source files,
              remote worktrees, and worktrees outside bigbud-managed storage are kept.
            </p>
          </div>
          <div aria-label="Preview estimates">
            <p className="font-medium text-foreground">Estimated data to be deleted</p>
            <ul className="list-disc pl-5">
              <li>
                {preview.resourceEstimateComplete ? "" : "At least "}
                {preview.estimatedResourceCount} known resources
              </li>
              <li>
                {preview.attachmentEstimateComplete ? "" : "At least "}
                {preview.estimatedAttachmentCount} known attachments
              </li>
              <li>
                {preview.bytesEstimateComplete ? "" : "At least "}
                {formatRetentionBytes(preview.estimatedKnownBytes)} known size
              </li>
            </ul>
            {!preview.resourceEstimateComplete ||
            !preview.attachmentEstimateComplete ||
            !preview.bytesEstimateComplete ? (
              <p className="font-medium text-foreground">
                This is an estimate. Cleanup may find additional bigbud-managed resources when it
                runs.
              </p>
            ) : null}
          </div>
          <div>
            <p className="font-medium text-foreground">Not included in this cleanup</p>
            <p>
              Provider-remote conversations are not deleted. External worktrees and files whose
              ownership cannot be verified remain on disk and are reported after cleanup.
            </p>
            {preview.exclusionCounts.length > 0 ? (
              <ul className="list-disc pl-5">
                {preview.exclusionCounts.map((exclusion) => (
                  <li key={exclusion.reason}>
                    {formatRetentionExclusionReason(exclusion.reason)}: {exclusion.count}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No counted exclusions were returned. Final safety checks still apply.</p>
            )}
          </div>
          {preview.warnings.length > 0 ? (
            <div role="alert" className="font-medium text-foreground">
              <p>Preview warnings</p>
              <ul className="list-disc pl-5">
                {preview.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : (
        <p role="status" aria-live="polite">
          Preparing a server-authoritative preview…
        </p>
      )}
      <p className="flex items-start gap-2 font-medium text-destructive">
        <AlertTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        {trigger === "policy-change"
          ? "Future cleanup removes eligible threads and verified managed resources. Export or back up anything you need first."
          : "This cleanup removes eligible threads and verified managed resources. Export or back up anything you need first."}
      </p>
    </div>
  );
}
