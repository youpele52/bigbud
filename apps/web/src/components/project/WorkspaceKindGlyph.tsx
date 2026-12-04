import { CloudServerIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { WorkspaceKind, WorkspaceKindStatus } from "@bigbud/shared/workspaceKind";
import { LaptopMinimalIcon } from "lucide-react";

const STATUS_TEXT_CLASS: Record<WorkspaceKindStatus, string> = {
  ok: "text-emerald-500",
  pending: "text-amber-500",
  failed: "text-red-500",
  none: "",
};

/** Presentational workspace kind glyph: laptop (local), cloud-server with no status dot
 * (remote), or a server with status dots (remote backend). */
export function WorkspaceKindGlyph({
  className,
  kind,
  status,
}: {
  className?: string | undefined;
  kind: WorkspaceKind;
  status: WorkspaceKindStatus;
}) {
  if (kind === "local") return <LaptopMinimalIcon aria-hidden="true" className={className} />;
  if (kind === "remote") {
    // Remote workspaces show no status dot; reachability stays in the accessible label/title.
    return (
      <span aria-hidden="true" className="relative inline-flex shrink-0">
        <HugeiconsIcon className={className} icon={CloudServerIcon} size={12} strokeWidth={1.5} />
      </span>
    );
  }
  return (
    <svg
      aria-hidden="true"
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect width="20" height="8" x="2" y="2" rx="2" ry="2" />
      <rect width="20" height="8" x="2" y="14" rx="2" ry="2" />
      {[6, 18].map((cy) => (
        <circle
          key={cy}
          className={STATUS_TEXT_CLASS[status]}
          cx="6"
          cy={cy}
          r="1.35"
          fill="currentColor"
          stroke="none"
        />
      ))}
    </svg>
  );
}
