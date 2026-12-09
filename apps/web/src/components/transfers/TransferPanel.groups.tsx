import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { useId, type ReactNode } from "react";
import { isBrowserUploadActive } from "./browserUpload.sessions";

export function canPauseTransfer(snapshot: TransferSnapshot) {
  return (
    (snapshot.state === "queued" ||
      snapshot.state === "scanning" ||
      snapshot.state === "running") &&
    !isBrowserUploadActive(snapshot.transferId)
  );
}

export function groupTransfers(snapshots: readonly TransferSnapshot[]) {
  const ongoing: TransferSnapshot[] = [];
  const completed: TransferSnapshot[] = [];
  const issues: TransferSnapshot[] = [];
  for (const snapshot of snapshots) {
    switch (snapshot.state) {
      case "done":
        if (snapshot.published.length > 0 || snapshot.warnings.length > 0) {
          completed.push(snapshot);
        }
        break;
      case "doneWithWarnings":
        completed.push(snapshot);
        break;
      case "cancelled":
        if (snapshot.published.length > 0) issues.push(snapshot);
        break;
      case "failed":
      case "expired":
      case "outcomeUnknown":
        issues.push(snapshot);
        break;
      default:
        ongoing.push(snapshot);
    }
  }
  return { ongoing, completed, issues };
}

export function TransferGroup({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className="sr-only">
        {title}
      </h3>
      <ul className="divide-y">{children}</ul>
    </section>
  );
}
