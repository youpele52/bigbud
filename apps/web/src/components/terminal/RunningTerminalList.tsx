import { RefreshCwIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import type { RunningTerminalListRow } from "./RunningTerminalList.logic";
import { RunningTerminalRowView } from "./RunningTerminalList.row";

export interface RunningTerminalListSection<Row extends RunningTerminalListRow> {
  readonly key: string;
  /** The text-xs muted label; the row count follows it. */
  readonly title: string;
  readonly rows: ReadonlyArray<Row>;
  /** Mutes the row names (terminals that belong elsewhere). */
  readonly muted?: boolean | undefined;
  /** Loading or error text for this section; shown even while it has no rows. */
  readonly notice?: ReactNode;
}

interface RunningTerminalListProps<Row extends RunningTerminalListRow> {
  /** Header, e.g. "Running terminals · my-project". */
  readonly title: string;
  /** The header's "N live"; defaults to every listed row. */
  readonly liveCount?: number | undefined;
  readonly rows: ReadonlyArray<Row>;
  /** Further sections under a divider, e.g. "In other threads" or "In background". */
  readonly sections?: ReadonlyArray<RunningTerminalListSection<Row>> | undefined;
  /** Rows a bulk "Close idle" would close; the button shows only when there are some. */
  readonly idleCount: number;
  /** While true every action is disabled (a confirmed operation is in flight). */
  readonly disabled?: boolean | undefined;
  /** Per-row override of `disabled`, e.g. only rows whose source is busy. */
  readonly rowDisabled?: ((row: Row) => boolean) | undefined;
  /** Accessible name of a row's name button. */
  readonly showLabel: (row: Row) => string;
  /** Accessible name and tooltip of a row's × action. */
  readonly closeLabel: string;
  readonly onShow: (row: Row) => void;
  readonly onClose: (row: Row) => void;
  readonly onKeep?: ((row: Row) => void) | undefined;
  readonly onCloseAll: () => void;
  readonly onCloseIdle: () => void;
  /** Adds a small refresh affordance to the header. */
  readonly onRefresh?: (() => void) | undefined;
  readonly refreshing?: boolean | undefined;
  /** Loading, empty and error text, shown above the rows. */
  readonly notice?: ReactNode;
  /** Extra footer content on the left, e.g. a "More" pager. */
  readonly footerStart?: ReactNode;
  readonly className?: string | undefined;
}

/**
 * The running-terminal list shared by the sidebar project popover and the terminal menu's
 * "Remote terminals": a header with the live count, one row per terminal (state dot, name,
 * ×), and a footer with "Close all" and "Close idle (N)". Presentational: callers own actions.
 */
export function RunningTerminalList<Row extends RunningTerminalListRow>(
  props: RunningTerminalListProps<Row>,
) {
  const sections = props.sections ?? [];
  const listed =
    props.rows.length + sections.reduce((sum, section) => sum + section.rows.length, 0);
  const liveCount = props.liveCount ?? listed;
  const disabled = props.disabled === true;
  const renderRow = (row: Row, muted: boolean) => (
    <RunningTerminalRowView
      key={row.key}
      row={row}
      muted={muted}
      disabled={props.rowDisabled ? props.rowDisabled(row) : disabled}
      showLabel={props.showLabel(row)}
      closeLabel={props.closeLabel}
      onShow={() => props.onShow(row)}
      onClose={() => props.onClose(row)}
      onKeep={props.onKeep ? () => props.onKeep?.(row) : undefined}
    />
  );
  return (
    <div className={cn("flex flex-col gap-0.5 text-xs", props.className)}>
      <div className="flex items-center justify-between gap-2 pb-1">
        <span className="truncate font-medium">{props.title}</span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          {liveCount} live
          {props.onRefresh ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Refresh terminals"
              title="Refresh terminals"
              disabled={disabled || props.refreshing === true}
              onClick={props.onRefresh}
            >
              <RefreshCwIcon className={props.refreshing ? "animate-spin" : undefined} />
            </Button>
          ) : null}
        </span>
      </div>
      {props.notice}
      {/* Only the rows scroll, so the title and the Close all footer stay visible. */}
      <div
        data-running-terminal-rows
        className="flex max-h-72 min-h-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain"
      >
        {props.rows.map((row) => renderRow(row, false))}
        {sections.map((section) =>
          section.rows.length > 0 || section.notice ? (
            <div key={section.key} className="contents">
              <div className="mt-1 flex items-center justify-between gap-2 border-t border-border pt-2 text-xs text-muted-foreground">
                <span>
                  {section.title}
                  {section.rows.length > 0 ? ` (${section.rows.length})` : ""}
                </span>
              </div>
              {section.notice}
              {section.rows.map((row) => renderRow(row, section.muted === true))}
            </div>
          ) : null,
        )}
      </div>
      {listed > 0 || props.footerStart ? (
        <div className="mt-1 flex items-center justify-end gap-2 border-t border-border pt-2">
          {props.footerStart ? <div className="mr-auto">{props.footerStart}</div> : null}
          {listed > 0 ? (
            <Button
              size="xs"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              disabled={disabled}
              onClick={props.onCloseAll}
            >
              Close all
            </Button>
          ) : null}
          {props.idleCount > 0 ? (
            <Button size="xs" variant="outline" disabled={disabled} onClick={props.onCloseIdle}>
              Close idle ({props.idleCount})
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
