import { type ThreadId, type TerminalEvent, type TerminalSessionSnapshot } from "@bigbud/contracts";

import {
  type TerminalEventEntry,
  type ThreadTerminalLaunchContext,
  type ThreadTerminalState,
} from "./helpers.store";
import type { TerminalSessionInventory } from "@bigbud/contracts/workspace/terminal.stream.ts";
import type { TerminalAgentKind } from "./terminal.store.agentKind";
import type { TerminalAgentVersion } from "./terminal.store.identity";
import type { TerminalLayoutMode, TerminalLayoutState } from "./terminal.store.layout";

export interface TerminalStateStoreState extends TerminalLayoutState {
  dismissedTerminalPanes?: import("./terminal.store.dismiss").DismissedTerminalPanes | undefined;
  terminalProfileLaunches: Record<
    string,
    import("../../lib/terminalProfileLaunch").TerminalProfileLaunch
  >;
  terminalTransportOutcomesByKey: Record<
    string,
    import("@bigbud/contracts/workspace/terminal.ts").TerminalTransportOutcome
  >;
  setTerminalTransportOutcome: (
    threadId: ThreadId,
    terminalId: string,
    outcome: import("@bigbud/contracts/workspace/terminal.ts").TerminalTransportOutcome | null,
  ) => void;
  terminalRecoveryReplacementsByKey: Record<
    string,
    import("@bigbud/contracts/workspace/terminal.ts").TerminalRecoveryReplacement
  >;
  setTerminalRecoveryReplacement: (
    threadId: ThreadId,
    terminalId: string,
    replacement:
      | import("@bigbud/contracts/workspace/terminal.ts").TerminalRecoveryReplacement
      | null,
  ) => void;
  setTerminalLayout: (threadId: string, mode: TerminalLayoutMode) => void;
  terminalWslDistributionByThreadId: Record<string, string>;
  setTerminalWslDistribution: (threadId: ThreadId, distribution: string | null) => void;
  terminalStateByThreadId: Record<ThreadId, ThreadTerminalState>;
  panelTerminalStateByThreadId: Record<ThreadId, ThreadTerminalState>;
  terminalLabelOverridesByThreadId: Record<ThreadId, Record<string, string>>;
  terminalLaunchContextByThreadId: Record<ThreadId, ThreadTerminalLaunchContext>;
  terminalEventEntriesByKey: Record<string, ReadonlyArray<TerminalEventEntry>>;
  terminalAgentProviderByKey: Record<string, TerminalAgentKind | null>;
  terminalAgentVersionByKey: Record<string, TerminalAgentVersion>;
  terminalEventLastIdsByKey: Record<string, number>;
  nextTerminalEventId: number;
  /** Set by hydration: the next authoritative inventory drops restored panes it lacks. */
  restoredPanesAwaitingInventory?: boolean;
  setTerminalOpen: (threadId: ThreadId, open: boolean) => void;
  viewLiveTerminalGeneration: (
    threadId: ThreadId,
    terminalId: string,
    generation: string,
  ) => boolean;
  setTerminalHeight: (threadId: ThreadId, height: number) => void;
  splitTerminal: (
    threadId: ThreadId,
    terminalId: string,
    profile?: import("../../lib/terminalProfileLaunch").TerminalProfileLaunch,
    direction?: import("../../lib/terminalSplitLayout").TerminalSplitDirection,
  ) => void;
  newTerminal: (
    threadId: ThreadId,
    terminalId: string,
    profile?: import("../../lib/terminalProfileLaunch").TerminalProfileLaunch,
  ) => void;
  /** `restored`: a new pane for a terminal that already exists, which only ever reattaches. */
  ensureTerminal: (
    threadId: ThreadId,
    terminalId: string,
    options?: { open?: boolean; active?: boolean; restored?: boolean },
  ) => void;
  setActiveTerminal: (threadId: ThreadId, terminalId: string) => void;
  closeTerminal: (threadId: ThreadId, terminalId: string) => void;
  setTerminalLabelOverride: (threadId: ThreadId, terminalId: string, label: string) => void;
  clearTerminalLabelOverride: (threadId: ThreadId, terminalId: string) => void;
  setPanelTerminalOpen: (threadId: ThreadId, open: boolean) => void;
  setPanelTerminalHeight: (threadId: ThreadId, height: number) => void;
  splitPanelTerminal: (
    threadId: ThreadId,
    terminalId: string,
    profile?: import("../../lib/terminalProfileLaunch").TerminalProfileLaunch,
    direction?: import("../../lib/terminalSplitLayout").TerminalSplitDirection,
  ) => void;
  newPanelTerminal: (
    threadId: ThreadId,
    terminalId: string,
    profile?: import("../../lib/terminalProfileLaunch").TerminalProfileLaunch,
  ) => void;
  ensurePanelTerminal: (
    threadId: ThreadId,
    terminalId: string,
    options?: { open?: boolean; active?: boolean },
  ) => void;
  setPanelActiveTerminal: (threadId: ThreadId, terminalId: string) => void;
  closePanelTerminal: (threadId: ThreadId, terminalId: string) => void;
  /** The host closed this pane's terminal (idle, memory, limit, orphan, quit): drop the pane. */
  removeEndedTerminal: (threadId: ThreadId, terminalId: string) => void;
  setTerminalLaunchContext: (threadId: ThreadId, context: ThreadTerminalLaunchContext) => void;
  clearTerminalLaunchContext: (threadId: ThreadId) => void;
  setTerminalActivity: (
    threadId: ThreadId,
    terminalId: string,
    hasRunningSubprocess: boolean,
  ) => void;
  markTerminalAgentActive: (threadId: string, terminalId: string) => void;
  recordTerminalEvent: (event: TerminalEvent) => void;
  applyTerminalEvent: (event: TerminalEvent) => void;
  applyTerminalEvents: (events: ReadonlyArray<TerminalEvent>) => void;
  reconcileTerminalInventory: (inventory: TerminalSessionInventory) => void;
  hydrateTerminalAgentFromSnapshot: (snapshot: TerminalSessionSnapshot) => void;
  clearTerminalState: (threadId: ThreadId) => void;
  removeTerminalState: (threadId: ThreadId) => void;
  removeOrphanedTerminalStates: (activeThreadIds: Set<ThreadId>) => void;
}
