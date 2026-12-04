import {
  CollapseIcon,
  ExpandIcon,
  SidebarRight01Icon,
  SidebarRightIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Minus, Plus, SquareSplitHorizontal, XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Menu, MenuItem, MenuPopup, MenuShortcut, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { TerminalCloseChoices, type TerminalCloseChoice } from "./TerminalCloseChoices";
import { TerminalActionButton } from "./TerminalActionButton";
import type { ThreadId } from "@bigbud/contracts";
import { TerminalTargetPicker } from "./TerminalTargetPicker";
import { TerminalProfilePicker } from "./TerminalProfilePicker";
import type { TerminalSplitDirection } from "../../lib/terminalSplitLayout";
import type { TerminalProfileLaunch } from "../../lib/terminalProfileLaunch";

export interface ThreadTerminalDrawerToolbarProps {
  threadId?: ThreadId | undefined;
  hasReachedSplitLimit: boolean;
  renameTerminalActionLabel: string;
  splitTerminalActionLabel: string;
  splitShortcuts?: Record<TerminalSplitDirection, string | null> | undefined;
  newTerminalActionLabel: string;
  findShortcutLabel?: string | undefined;
  closeTerminalActionLabel: string;
  resolvedActiveTerminalId: string;
  onRenameTerminalAction: () => void;
  onSplitTerminalAction: (direction: TerminalSplitDirection) => void;
  onNewTerminalAction: (profile?: TerminalProfileLaunch) => void;
  onCloseTerminal: (terminalId: string) => void;
  closeChoices?: ReadonlyArray<TerminalCloseChoice> | undefined;
  closeMenuOpen?: boolean | undefined;
  onCloseMenuOpenChange?: ((open: boolean) => void) | undefined;
  expanded?: boolean;
  onToggleExpanded?: (() => void) | undefined;
  onMinimize?: (() => void) | undefined;
  variant?: "floating" | "sidebar";
  terminalList?: { id: string; visible: boolean; label: string; onToggle: () => void };
}

/** Shared action strip for the single-terminal and multi-terminal drawer layouts. */
export function ThreadTerminalDrawerToolbar({
  threadId,
  hasReachedSplitLimit,
  splitTerminalActionLabel,
  splitShortcuts,
  newTerminalActionLabel,
  findShortcutLabel,
  closeTerminalActionLabel,
  resolvedActiveTerminalId,
  onRenameTerminalAction,
  onSplitTerminalAction,
  onNewTerminalAction,
  onCloseTerminal,
  closeChoices,
  closeMenuOpen,
  onCloseMenuOpenChange,
  expanded = false,
  onToggleExpanded,
  onMinimize,
  variant = "floating",
  terminalList,
}: ThreadTerminalDrawerToolbarProps) {
  const sidebar = variant === "sidebar";
  const buttonClassName = cn(
    "inline-flex items-center transition-colors",
    sidebar ? "h-full px-1 hover:bg-accent/70" : "p-1 hover:bg-accent",
    "text-muted-foreground hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
  );
  const expansionLabel = expanded ? "Restore split view" : "Expand terminal";
  const dividerClassName = sidebar ? "h-full w-px bg-border/70" : "h-4 w-px bg-border/80";

  return (
    <div className={cn("inline-flex items-center", sidebar && "h-full")}>
      {threadId && (
        <TerminalTargetPicker
          threadId={threadId}
          terminalId={resolvedActiveTerminalId}
          compact={sidebar}
        />
      )}
      <TerminalActionButton
        className={buttonClassName}
        onClick={() => onNewTerminalAction()}
        label={newTerminalActionLabel}
      >
        <Plus className="size-3.25" />
      </TerminalActionButton>
      {threadId && (
        <TerminalProfilePicker
          threadId={threadId}
          terminalId={resolvedActiveTerminalId}
          onNewTerminal={onNewTerminalAction}
          findShortcutLabel={findShortcutLabel}
          onRename={onRenameTerminalAction}
        />
      )}
      <Menu>
        <MenuTrigger
          aria-label={splitTerminalActionLabel}
          title={splitTerminalActionLabel}
          disabled={hasReachedSplitLimit}
          className={cn(
            buttonClassName,
            hasReachedSplitLimit && "cursor-not-allowed opacity-45 hover:bg-transparent",
          )}
        >
          <SquareSplitHorizontal aria-hidden="true" className="size-3.25" />
        </MenuTrigger>
        <MenuPopup align="end">
          {(
            [
              ["down", "Split Bottom"],
              ["right", "Split Right"],
            ] as const
          ).map(([direction, label]) => (
            <MenuItem
              key={direction}
              className="text-sm"
              aria-label={label}
              disabled={hasReachedSplitLimit}
              onClick={() => onSplitTerminalAction(direction)}
            >
              {label}
              {splitShortcuts?.[direction] && (
                <MenuShortcut>{splitShortcuts?.[direction]}</MenuShortcut>
              )}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
      <div className={dividerClassName} />
      {closeChoices && closeChoices.length > 1 ? (
        <Popover open={closeMenuOpen} onOpenChange={onCloseMenuOpenChange}>
          <PopoverTrigger
            className={buttonClassName}
            aria-label={closeTerminalActionLabel}
            title={closeTerminalActionLabel}
          >
            <XIcon className="size-3.25" />
          </PopoverTrigger>
          <PopoverPopup
            align="end"
            className="w-max min-w-64 max-w-[min(28rem,var(--available-width))]"
          >
            <TerminalCloseChoices
              choices={closeChoices}
              threadId={threadId}
              onClose={onCloseTerminal}
              dismiss={() => onCloseMenuOpenChange?.(false)}
            />
          </PopoverPopup>
        </Popover>
      ) : (
        <TerminalActionButton
          className={buttonClassName}
          onClick={() => onCloseTerminal(resolvedActiveTerminalId)}
          label={closeTerminalActionLabel}
        >
          <XIcon className="size-3.25" />
        </TerminalActionButton>
      )}
      {onMinimize && (
        <TerminalActionButton
          className={buttonClassName}
          onClick={onMinimize}
          label="Minimize terminal"
        >
          <Minus className="size-3.25" />
        </TerminalActionButton>
      )}
      {onToggleExpanded && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className={buttonClassName}
                onClick={onToggleExpanded}
                aria-label={expansionLabel}
              />
            }
          >
            {expanded ? (
              <HugeiconsIcon aria-hidden="true" icon={CollapseIcon} className="size-3.25" />
            ) : (
              <HugeiconsIcon aria-hidden="true" icon={ExpandIcon} className="size-3.25" />
            )}
          </TooltipTrigger>
          <TooltipPopup
            side="bottom"
            className="pointer-events-none"
            positionerClassName="pointer-events-none"
          >
            {expansionLabel}
          </TooltipPopup>
        </Tooltip>
      )}
      {terminalList && (
        <TerminalActionButton
          className={buttonClassName}
          onClick={terminalList.onToggle}
          label={terminalList.label}
          aria-controls={terminalList.id}
          aria-expanded={terminalList.visible}
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-3.5"
            icon={terminalList.visible ? SidebarRight01Icon : SidebarRightIcon}
            size={14}
            strokeWidth={1.5}
          />
        </TerminalActionButton>
      )}
    </div>
  );
}
