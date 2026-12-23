import { PendingRequestIcon } from "../chat/common/PendingRequestIcon";
import { SIDEBAR_COMPACT_ICON_SIZE_CLASS } from "./Sidebar.iconSizes";
import { type resolveThreadStatusPill } from "./Sidebar.logic";

export function SidebarThreadStatusLabel({
  status,
  compact = false,
  hideDot = false,
}: {
  status: NonNullable<ReturnType<typeof resolveThreadStatusPill>>;
  compact?: boolean;
  hideDot?: boolean;
}) {
  if (status.label === "Awaiting Input" || status.label === "Pending Approval") {
    return (
      <span
        role="img"
        aria-label={status.label}
        title={status.label}
        className="inline-flex shrink-0 items-center justify-center text-warning"
      >
        <PendingRequestIcon size={12} breathe className={SIDEBAR_COMPACT_ICON_SIZE_CLASS} />
      </span>
    );
  }

  if (compact) {
    return (
      <span
        title={status.label}
        className={`inline-flex ${SIDEBAR_COMPACT_ICON_SIZE_CLASS} shrink-0 items-center justify-center ${status.colorClass}`}
      >
        {!hideDot && (
          <span
            className={`size-2 rounded-full ${status.dotClass} ${
              status.pulse ? "animate-pulse" : ""
            }`}
          />
        )}
        <span className="sr-only">{status.label}</span>
      </span>
    );
  }

  return (
    <span
      title={status.label}
      className={`inline-flex items-center gap-1 text-[10px] ${status.colorClass}`}
    >
      {!hideDot && (
        <span
          className={`h-1.5 w-1.5 rounded-full ${status.dotClass} ${
            status.pulse ? "animate-pulse" : ""
          }`}
        />
      )}
      <span className={`hidden md:inline ${status.pulse ? "shimmer" : ""}`}>{status.label}</span>
    </span>
  );
}
