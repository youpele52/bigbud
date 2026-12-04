import type { ThreadId } from "@bigbud/contracts";
import { TerminalIcon } from "lucide-react";
import { useEffect, useState, type SyntheticEvent } from "react";

import { useTerminalStateStore } from "../../stores/terminal";
import {
  idleRemoteTerminals,
  REMOTE_STOP_PROMPT,
  type RemoteTerminalRow,
} from "../terminal/RemoteTerminalList.logic";
import { revealExistingTerminal } from "../terminal/revealTerminal";
import { RunningTerminalList } from "../terminal/RunningTerminalList";
import { identifyTerminal } from "../terminal/RunningTerminalList.identity";
import {
  numberDuplicateTitles,
  type RunningTerminalListRow,
} from "../terminal/RunningTerminalList.logic";
import { requestTerminalClose } from "../terminal/terminalCloseGuard";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  closeAllProjectTerminals,
  closeIdleProjectTerminals,
  closeProjectTerminal,
  keepProjectTerminalOpen,
} from "./SidebarProjectTerminals.actions";
import { useBackgroundProjectTerminals } from "./SidebarProjectTerminals.background";
import { useTerminalThreads, type TerminalListScope } from "./SidebarProjectTerminals.hooks";
import {
  countProjectTerminals,
  idleProjectTerminals,
  projectTerminalBadgeText,
  projectTerminalRows,
  toRunningTerminalListRow,
  visibleThreadLiveness,
  type ProjectTerminalRow,
} from "./SidebarProjectTerminals.logic";
import { TERMINAL_LIVENESS_REFRESH_MS } from "./SidebarThreadRow.status";

const NO_SCOPE: TerminalListScope = { kind: "none" };

type OpenRow = ProjectTerminalRow & RunningTerminalListRow;
type ListRow = OpenRow | RemoteTerminalRow;
const isBackground = (row: ListRow): row is RemoteTerminalRow => "session" in row;
const busyTitles = (list: ReadonlyArray<ListRow>) =>
  list.filter((row) => row.state === "busy").map((row) => row.title);

/** The project header must not see clicks meant for the list (expand, drag, swipe). */
function stopHeader(event: SyntheticEvent) {
  event.stopPropagation();
}

/** Re-renders on a slow clock while the list is open, so "closes in" stays current. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), TERMINAL_LIVENESS_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [ticking]);
  return now;
}

/**
 * The project header's live-terminal count. Clicking it lists the project's running terminals by
 * thread, with open, close and keep-open actions, and, for a remote-agent workspace, its shells
 * running in the background (attach or stop), counted even when no pane is open. Hidden while
 * the project has none.
 */
export function SidebarProjectTerminals({
  scope,
  title,
  executionTargetId,
  navigateToThread,
  otherScope,
}: {
  readonly scope: TerminalListScope;
  /** The project the list belongs to; omitted where the context already says it (Inyosira). */
  readonly title?: string | undefined;
  /**
   * The workspace's target: close fallback for panes (each pane's own launch target is
   * authoritative) and, when a remote agent, the host whose background shells are listed.
   */
  readonly executionTargetId?: string | undefined;
  readonly navigateToThread: (threadId: ThreadId) => void;
  /** Also list live terminals of threads outside `scope` (Present: ones left behind elsewhere). */
  readonly otherScope?: TerminalListScope | undefined;
}) {
  const [requestedOpen, setOpen] = useState(false);
  const threads = useTerminalThreads(scope);
  const otherThreads = useTerminalThreads(otherScope ?? NO_SCOPE);
  const count = countProjectTerminals(threads);
  const openKeys = new Set(
    threads.flatMap((thread) =>
      Object.keys(visibleThreadLiveness(thread)).map((id) => `${thread.threadId}:${id}`),
    ),
  );
  const background = useBackgroundProjectTerminals({
    projectId: scope.kind === "project" ? scope.projectId : null,
    executionTargetId,
    openKeys,
  });
  const hidden = background.rows.length;
  const total = count + hidden;
  // Open only while there is something to list: an empty list never reopens on its own later.
  const open = requestedOpen && total > 0;
  const now = useNow(open);
  useEffect(() => {
    if (total === 0) setOpen(false);
  }, [total]);
  if (total === 0) return null;

  const store = useTerminalStateStore.getState();
  const toRows = (list: typeof threads): OpenRow[] =>
    open
      ? projectTerminalRows({
          threads: list,
          identify: (threadId, terminalId) => identifyTerminal(store, threadId, terminalId),
          nowMs: now,
        }).map(toRunningTerminalListRow)
      : [];
  // Names are numbered across every section, so two "DevWorld" shells never look the same.
  const [rows = [], otherRows = [], backgroundRows = []] = numberDuplicateTitles<ListRow>([
    toRows(threads),
    toRows(otherThreads),
    open ? background.rows : [],
  ]) as [OpenRow[], OpenRow[], RemoteTerminalRow[]];
  // One footer action for every idle row the popover lists, in any section.
  const openRows = [...rows, ...otherRows];
  const openIdle = idleProjectTerminals(openRows);
  const backgroundIdle = idleRemoteTerminals(backgroundRows);
  const target = (row: ProjectTerminalRow) => ({
    threadId: row.threadId,
    terminalId: row.terminalId,
    executionTargetId,
  });
  const { remote } = background;
  const showRow = (row: ListRow) => {
    setOpen(false);
    if (!isBackground(row)) {
      revealExistingTerminal(row.threadId, row.terminalId, { fullscreen: true });
      navigateToThread(row.threadId);
      return;
    }
    // A background shell belongs to its own thread: attach it there, then show it full size.
    const threadId = row.session.threadId as ThreadId;
    navigateToThread(threadId);
    void remote.attach(row.session).then((attached) => {
      if (attached) revealExistingTerminal(threadId, row.session.terminalId, { fullscreen: true });
    });
  };
  const closeRow = (row: ListRow) => {
    if (!isBackground(row)) return closeProjectTerminal(target(row));
    requestTerminalClose({
      threadId: row.session.threadId as ThreadId,
      terminalId: row.session.terminalId,
      close: () => void remote.stop(row.session),
      prompt: REMOTE_STOP_PROMPT,
    });
  };
  const backgroundNotice =
    remote.busy && backgroundRows.length === 0 ? (
      <p className="py-1 text-xs text-muted-foreground">Looking for background shells…</p>
    ) : remote.error ? (
      <p role="alert" className="py-1 text-xs text-destructive">
        {remote.error}
      </p>
    ) : null;
  const badge = projectTerminalBadgeText({ open: count, background: hidden, title });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // Rediscover background shells each time the list opens; never in the background.
        if (next) remote.refresh();
      }}
    >
      <PopoverTrigger
        aria-label={badge.label}
        title={badge.tooltip}
        data-thread-selection-safe
        className="inline-flex h-4 shrink-0 cursor-pointer items-center gap-0.5 rounded-full border border-border px-1.5 text-xs leading-none font-medium text-muted-foreground tabular-nums transition-colors hover:bg-background hover:text-foreground"
        onPointerEnter={background.prefetch}
        onFocus={background.prefetch}
        onPointerDown={stopHeader}
        onClick={stopHeader}
        onKeyDown={stopHeader}
        onContextMenu={stopHeader}
      >
        <TerminalIcon aria-hidden="true" className="size-2.5" />
        {count > 0 ? count : null}
        {hidden > 0 ? (
          <span className="font-normal opacity-70">
            {count > 0 ? "+" : null}
            {hidden}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup
        side="right"
        align="start"
        className="w-max min-w-80 max-w-[min(28rem,var(--available-width))] max-h-96"
        // Focus the first row only when opened from the keyboard; a click shows no focus ring.
        initialFocus={(openType) => openType === "keyboard"}
        data-thread-selection-safe
        onPointerDown={stopHeader}
        onClick={stopHeader}
        onKeyDown={stopHeader}
        onContextMenu={stopHeader}
      >
        <RunningTerminalList<ListRow>
          className="-my-2"
          title={title ? `Running terminals · ${title}` : "Running terminals"}
          liveCount={count + backgroundRows.length}
          rows={rows}
          sections={[
            { key: "other", title: "In other threads", rows: otherRows, muted: true },
            {
              key: "background",
              title: "In background",
              rows: backgroundRows,
              notice: background.target ? backgroundNotice : null,
            },
          ]}
          idleCount={openIdle.length + backgroundIdle.length}
          disabled={remote.busy && backgroundRows.length > 0}
          rowDisabled={(row) => isBackground(row) && remote.busy}
          showLabel={(row) => `${isBackground(row) ? "Open" : "Show"} ${row.title}`}
          closeLabel="Close terminal"
          onShow={showRow}
          onClose={closeRow}
          onKeep={(row) => {
            if (!isBackground(row)) void keepProjectTerminalOpen(target(row));
          }}
          onCloseAll={() => {
            setOpen(false);
            closeAllProjectTerminals(openRows.map(target), busyTitles(openRows), {
              count: backgroundRows.length,
              busyLabels: busyTitles(backgroundRows),
              stopAll: () => void remote.stopMany(backgroundRows.map((row) => row.session)),
            });
          }}
          onCloseIdle={() => {
            closeIdleProjectTerminals(openIdle.map(target));
            if (backgroundIdle.length > 0)
              void remote.stopMany(
                backgroundIdle.map((row) => row.session),
                { skipBusy: true },
              );
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}
