import type { ReactNode } from "react";

export const pendingApprovalSurfaceStyles = {
  frame:
    "mx-auto w-full max-w-[calc(52rem*2/3)] overflow-hidden rounded-[20px] border border-warning/35 bg-warning/5 shadow-xs",
  body: "space-y-2 px-3 py-2.5",
  description: "text-muted-foreground text-xs leading-5",
  detail:
    "max-h-28 overflow-auto rounded-lg border border-border/70 bg-muted/35 p-2 text-xs whitespace-pre-wrap break-words text-foreground",
} as const;

/** `icon` lets each app pass the pending-request icon it shares with questions. */
export function PendingApprovalHeader({
  summary,
  icon,
}: {
  readonly summary: string;
  readonly icon: ReactNode;
}) {
  return (
    <header className="flex items-start gap-2 border-b border-warning/20 px-3 py-2.5">
      {icon}
      <div className="min-w-0">
        <p className="font-medium text-sm text-foreground">Permission needed</p>
        <p className="mt-0.5 text-muted-foreground text-xs">{summary}</p>
      </div>
    </header>
  );
}
