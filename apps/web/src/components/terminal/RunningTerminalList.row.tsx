import { TimerResetIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  runningTerminalStateLabel,
  type RunningTerminalListRow,
  type RunningTerminalState,
} from "./RunningTerminalList.logic";
import { terminalAgentIcon } from "./terminalAgentIcons";

const DOT_CLASS: Record<RunningTerminalState, string> = {
  busy: "bg-info animate-pulse motion-reduce:animate-none",
  idle: "bg-muted-foreground/50",
  closing: "bg-warning",
  running: "bg-info/50",
  unknown: "bg-warning",
};

/** A row action as an icon; the label is its tooltip and accessible name. */
function IconAction({
  label,
  destructive = false,
  disabled = false,
  onClick,
  children,
}: {
  readonly label: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            disabled={disabled}
            className={destructive ? "hover:text-destructive" : undefined}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

/** The row's name; a tooltip appears only when the row has one. */
function RowName({
  row,
  label,
  muted,
  disabled,
  onShow,
}: {
  readonly row: RunningTerminalListRow;
  readonly label: string;
  readonly muted: boolean;
  readonly disabled: boolean;
  readonly onShow: () => void;
}) {
  const AgentIcon = row.agent ? terminalAgentIcon(row.agent) : null;
  const buttonProps = {
    type: "button" as const,
    "aria-label": label,
    disabled,
    onClick: onShow,
    className: `flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default ${muted ? "text-muted-foreground" : ""}`,
  };
  const content = (
    <>
      {AgentIcon ? <AgentIcon aria-hidden="true" className="size-3 shrink-0" /> : null}
      <span className="truncate">{row.title}</span>
      {row.marker ? (
        <span className="shrink-0 text-xs text-muted-foreground">· {row.marker}</span>
      ) : null}
    </>
  );
  if (!row.tooltip) return <button {...buttonProps}>{content}</button>;
  return (
    <Tooltip>
      <TooltipTrigger render={<button {...buttonProps} />}>{content}</TooltipTrigger>
      <TooltipPopup side="top">{row.tooltip}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * One terminal: state dot, agent logo and name, actions. Clicking the name opens the terminal;
 * the optional second line carries the folder or an idle-close countdown.
 */
export function RunningTerminalRowView({
  row,
  muted = false,
  disabled = false,
  showLabel,
  closeLabel,
  onShow,
  onClose,
  onKeep,
}: {
  readonly row: RunningTerminalListRow;
  readonly muted?: boolean;
  readonly disabled?: boolean;
  /** Accessible name of the name button, e.g. "Show Terminal 2". */
  readonly showLabel: string;
  /** Accessible name and tooltip of the × action. */
  readonly closeLabel: string;
  readonly onShow: () => void;
  readonly onClose: () => void;
  /** Offered only while the row is `closing`. */
  readonly onKeep?: (() => void) | undefined;
}) {
  const stateLabel = runningTerminalStateLabel(row.state);
  return (
    <div className="-mx-2 flex items-center gap-2 rounded-md px-2 py-0.5 hover:bg-accent">
      <span
        role="img"
        aria-label={stateLabel}
        title={stateLabel}
        className={`size-2 shrink-0 rounded-full ${DOT_CLASS[row.state]}`}
      />
      <div className="min-w-0 flex-1">
        <RowName row={row} label={showLabel} muted={muted} disabled={disabled} onShow={onShow} />
        {row.detail ? (
          <div className="truncate text-xs text-muted-foreground">{row.detail}</div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {row.state === "closing" && onKeep ? (
          <IconAction label="Keep open" disabled={disabled} onClick={onKeep}>
            <TimerResetIcon />
          </IconAction>
        ) : null}
        <IconAction label={closeLabel} destructive disabled={disabled} onClick={onClose}>
          <XIcon />
        </IconAction>
      </div>
    </div>
  );
}
