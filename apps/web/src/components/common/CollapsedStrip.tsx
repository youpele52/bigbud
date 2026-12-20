import { ChevronDownIcon, ChevronRightIcon, StickyNoteIcon } from "lucide-react";
import type { HTMLAttributes } from "react";

import { cn } from "~/lib/utils";

export const COLLAPSE_TOGGLE_BUTTON_CLASS =
  "inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

interface CollapseToggleButtonProps {
  label: string;
  onToggle: () => void;
}

/** Expanded-state header chevron (`v`) that collapses a column into a strip. */
export function CollapseToggleButton({ label, onToggle }: CollapseToggleButtonProps) {
  return (
    <button
      type="button"
      className={COLLAPSE_TOGGLE_BUTTON_CLASS}
      aria-label={`Collapse ${label}`}
      onClick={onToggle}
    >
      <ChevronDownIcon className="size-3.5" />
    </button>
  );
}

interface CollapsedStripProps extends HTMLAttributes<HTMLDivElement> {
  label: string;
  count: number;
  onExpand: () => void;
}

/** Narrow vertical strip shown in place of a collapsed column (`>` chevron, rotated label, count). */
export function CollapsedStrip({
  label,
  count,
  onExpand,
  className,
  ...divProps
}: CollapsedStripProps) {
  return (
    <div
      {...divProps}
      className={cn(
        "flex w-11 shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-card/60",
        className,
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col items-center py-2">
        <button
          type="button"
          className={cn(COLLAPSE_TOGGLE_BUTTON_CLASS, "shrink-0")}
          aria-label={`Expand ${label}`}
          onClick={onExpand}
        >
          <ChevronRightIcon className="size-3.5" />
        </button>
        <div className="mt-3 flex min-h-0 flex-1 flex-col items-center gap-4">
          <span className="rounded-full bg-foreground/8 px-2 py-2 text-[11px] font-semibold uppercase tracking-wide text-foreground [writing-mode:vertical-rl]">
            {label}
          </span>
          <div className="flex flex-col items-center gap-1 text-muted-foreground [writing-mode:vertical-rl]">
            <StickyNoteIcon className="size-3.5 shrink-0 rotate-90" />
            <span className="text-xs tabular-nums">{count}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
