import type { ThreadId } from "@bigbud/contracts";
import { useTerminalStateStore } from "../../stores/terminal";
import { useTerminalLivenessStore } from "../../stores/terminal/terminalLiveness.store";
import { identifyKnownTerminal } from "./RunningTerminalList.identity";
import { numberDuplicateTitles, type RunningTerminalListRow } from "./RunningTerminalList.logic";
import { RunningTerminalRowView } from "./RunningTerminalList.row";

export interface TerminalCloseChoice {
  id: string;
  label: string;
  show: () => void;
}

export function TerminalCloseChoices({
  threadId,
  choices,
  onClose,
  dismiss,
}: {
  threadId: ThreadId | undefined;
  choices: ReadonlyArray<TerminalCloseChoice>;
  onClose: (id: string) => void;
  dismiss: () => void;
}) {
  const live = useTerminalLivenessStore((s) => (threadId ? s.byThreadId[threadId] : undefined));
  const store = useTerminalStateStore.getState();
  const [rows] = numberDuplicateTitles([
    choices.map((choice) => {
      const entry = live?.[choice.id];
      const identity = threadId && identifyKnownTerminal(store, threadId, choice.id);
      return {
        key: choice.id,
        order: choice.id,
        title: identity?.title ?? choice.label,
        agent: identity?.agent ?? null,
        state: !entry ? "unknown" : entry.busy ? "busy" : entry.idleClosesAt ? "closing" : "idle",
        detail: identity && identity.title !== choice.label ? choice.label : null,
        marker: null,
        tooltip: null,
        show: choice.show,
      } satisfies RunningTerminalListRow & { show: () => void };
    }),
  ]);
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="pb-1 font-medium">Running terminals</span>
      {rows?.map((row) => (
        <RunningTerminalRowView
          key={row.key}
          row={row}
          showLabel={`Show ${row.title}`}
          closeLabel={`Close ${row.title}`}
          onShow={() => {
            dismiss();
            row.show();
          }}
          onClose={() => {
            dismiss();
            onClose(row.key);
          }}
        />
      ))}
    </div>
  );
}
