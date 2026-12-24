import { TerminalIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { selectThreadSurfacePanes, useTerminalStateStore } from "../../stores/terminal";
import {
  selectThreadTerminalLiveness,
  useTerminalLivenessStore,
} from "../../stores/terminal/terminalLiveness.store";
import {
  useThreadHasAgentWorking,
  useThreadAgentPrompt,
} from "../../stores/terminal/terminalAgentStatus.store";
import {
  hasPendingIdleWarning,
  livenessForThreadPanes,
  TERMINAL_LIVENESS_REFRESH_MS,
  terminalStatusFromLiveness,
  type TerminalStatusIndicator,
} from "./SidebarThreadRow.status";

/** Re-renders on a slow clock only while an idle warning's countdown is shown. */
function useLivenessRefresh(ticking: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!ticking) return;
    const id = window.setInterval(() => setTick((tick) => tick + 1), TERMINAL_LIVENESS_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [ticking]);
}

const AGENT_APPROVAL_STATUS: TerminalStatusIndicator = {
  label: "Terminal agent needs approval",
  colorClass: "text-warning",
  pulse: true,
};
const AGENT_PROMPTS = {
  "needs-approval": AGENT_APPROVAL_STATUS,
  "needs-input": { ...AGENT_APPROVAL_STATUS, label: "Terminal agent has a question" },
};
const AGENT_WORKING_STATUS: TerminalStatusIndicator = {
  label: "Terminal agent working",
  colorClass: "text-info-foreground",
  pulse: true,
};

/**
 * The row's terminal glyph. Agent prompts and verified work win across all panes; then finished
 * terminal work (`finished`, in Needs you), followed by live terminal inventory (plan §11.2).
 */
export function SidebarThreadTerminalIndicator({
  threadId,
  finished,
}: {
  readonly threadId: string;
  readonly finished: TerminalStatusIndicator | null;
}) {
  const threadLiveness = useTerminalLivenessStore((state) =>
    selectThreadTerminalLiveness(state, threadId),
  );
  const panes = useTerminalStateStore(
    useShallow((state) => selectThreadSurfacePanes(state, threadId)),
  );
  const liveness = livenessForThreadPanes(threadLiveness, panes);
  const promptState = useThreadAgentPrompt(threadId);
  const agentWorking = useThreadHasAgentWorking(threadId);
  // Read on every render; the refresh only schedules renders while a countdown is visible.
  const now = Date.now();
  useLivenessRefresh(finished === null && hasPendingIdleWarning(liveness, now));
  const status =
    (promptState ? AGENT_PROMPTS[promptState] : null) ??
    (agentWorking ? AGENT_WORKING_STATUS : null) ??
    finished ??
    terminalStatusFromLiveness(liveness, now);
  if (!status) return null;
  return (
    <span
      data-slot="thread-terminal-indicator"
      role="img"
      aria-label={status.label}
      title={status.label}
      className={`inline-flex items-center justify-center ${status.colorClass}`}
    >
      <TerminalIcon
        aria-hidden="true"
        className={`size-3 ${status.pulse ? "animate-pulse motion-reduce:animate-none" : ""}`}
      />
    </span>
  );
}
