import type { TerminalAgentKind } from "../../stores/terminal/terminal.store.agentKind";

/**
 * Row tone: blue while a program runs (`busy`), amber while an idle close is pending (`closing`)
 * or the shell's state is uncertain (`unknown`), muted when idle or running with no foreground
 * information (`running`).
 */
export type RunningTerminalState = "busy" | "idle" | "closing" | "running" | "unknown";

/** How a running-terminal list names one terminal. */
export interface RunningTerminalIdentity {
  readonly title: string;
  readonly agent: TerminalAgentKind | null;
  /**
   * The name is the user's own (a rename) or the pane's visible tab label: shown as is and never
   * numbered. Derived names (agent, folder, "Terminal") are numbered when they repeat.
   */
  readonly fixed?: boolean | undefined;
}

/** One row of the shared running-terminal list, whatever surface lists it. */
export interface RunningTerminalListRow extends RunningTerminalIdentity {
  readonly key: string;
  readonly state: RunningTerminalState;
  /** The second line (text-xs), e.g. the folder or an idle-close countdown. */
  readonly detail: string | null;
  /** Shown when hovering the row's name, e.g. where the terminal lives. */
  readonly tooltip: string | null;
  /** A short tag after the name, e.g. "This pane". */
  readonly marker: string | null;
  /** Stable order among rows that share a derived name ("thread:terminal"). */
  readonly order: string;
}

/** The dot's meaning, for its tooltip and screen readers. */
export function runningTerminalStateLabel(state: RunningTerminalState): string {
  switch (state) {
    case "busy":
      return "Busy";
    case "closing":
      return "Idle, closing soon";
    case "running":
      return "Running";
    case "unknown":
      return "Status unknown; it may still be running";
    case "idle":
      return "Idle";
  }
}

/** The first sentence of a "Close all" confirmation: which terminals still run a process. */
export function runningTerminalsSummary(busyLabels: ReadonlyArray<string>): string {
  if (busyLabels.length === 0) return "None are running a process.";
  const verb = busyLabels.length === 1 ? "is" : "are";
  return `${busyLabels.length} ${verb} still running (${busyLabels.join(", ")}).`;
}

/**
 * Gives repeated derived names a number ("DevWorld 1", "DevWorld 2"…) across every section of one
 * list, in a stable order (`order`), so each row is distinct. Fixed names (renames, tab labels)
 * keep their text. Row positions are unchanged.
 */
export function numberDuplicateTitles<Row extends RunningTerminalListRow>(
  sections: ReadonlyArray<ReadonlyArray<Row>>,
): Row[][] {
  const groups = new Map<string, Row[]>();
  for (const row of sections.flat()) {
    const group = groups.get(row.title) ?? [];
    group.push(row);
    groups.set(row.title, group);
  }
  const numbered = new Map<Row, string>();
  for (const [title, group] of groups) {
    if (group.length < 2) continue;
    const derived = group
      .filter((row) => !row.fixed)
      .toSorted((a, b) => a.order.localeCompare(b.order, undefined, { numeric: true }));
    derived.forEach((row, index) => numbered.set(row, `${title} ${index + 1}`));
  }
  return sections.map((rows) =>
    rows.map((row) => {
      const title = numbered.get(row);
      return title === undefined ? row : { ...row, title };
    }),
  );
}
