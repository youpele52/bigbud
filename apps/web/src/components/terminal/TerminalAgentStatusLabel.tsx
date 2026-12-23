import type { TerminalAgentStatusState } from "@bigbud/contracts/workspace/terminal.activity.ts";
import { cn } from "~/lib/utils";
import { useTerminalAgentStatus } from "../../stores/terminal/terminalAgentStatus.store";

/** Only verified, user-relevant states are shown; idle and unknown stay quiet. */
const LABELS: Partial<Record<TerminalAgentStatusState, { text: string; className: string }>> = {
  working: { text: "Working", className: "text-blue-500" },
  "needs-input": { text: "Waiting for your answer", className: "text-amber-500" },
  "needs-approval": { text: "Needs approval", className: "text-amber-500" },
  finished: { text: "Turn finished", className: "text-green-500" },
  error: { text: "Error", className: "text-destructive" },
};

export function TerminalAgentStatusLabel({
  threadId,
  terminalId,
}: {
  threadId: string;
  terminalId: string;
}) {
  const status = useTerminalAgentStatus(threadId, terminalId);
  const label = status ? LABELS[status.state] : undefined;
  if (!label) return null;
  return (
    <span className={cn("ml-1 text-xs", label.className)} role="status">
      {label.text}
    </span>
  );
}
