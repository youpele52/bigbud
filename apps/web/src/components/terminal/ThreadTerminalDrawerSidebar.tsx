import { type ThreadId } from "@bigbud/contracts";
import { TerminalSquare, XIcon } from "lucide-react";
import { useId } from "react";

import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";

import { type ThreadTerminalGroup } from "../../models/types";
import type { TerminalAgentKind } from "../../stores/terminal/terminal.store.agentKind";
import {
  ThreadTerminalDrawerToolbar,
  type ThreadTerminalDrawerToolbarProps,
} from "./ThreadTerminalDrawerToolbar";
import { ThreadTerminalDrawerRenameEditor } from "./ThreadTerminalDrawerRenameEditor";
import { terminalAgentIcon } from "./terminalAgentIcons";
import { TerminalLifecycleLabel } from "./TerminalLifecycleStatus";
import { TerminalAgentStatusLabel } from "./TerminalAgentStatusLabel";

interface ThreadTerminalDrawerSidebarProps extends Pick<
  ThreadTerminalDrawerToolbarProps,
  | "splitTerminalActionLabel"
  | "splitShortcuts"
  | "onSplitTerminalAction"
  | "closeChoices"
  | "closeMenuOpen"
  | "onCloseMenuOpenChange"
> {
  threadId?: ThreadId;
  resolvedTerminalGroups: ReadonlyArray<ThreadTerminalGroup>;
  resolvedActiveTerminalId: string;
  normalizedTerminalIds: ReadonlyArray<string>;
  terminalLabelById: ReadonlyMap<string, string>;
  editingTerminalId: string | null;
  terminalRenameDraft: string;
  renameInputRef: (element: HTMLInputElement | null) => void;
  terminalProviderById: Readonly<Record<string, TerminalAgentKind>>;
  showGroupHeaders: boolean;
  sidebarPinned: boolean;
  sidebarPreview: boolean;
  onToggleSidebar: () => void;
  hasReachedSplitLimit: boolean;
  renameTerminalActionLabel: string;
  newTerminalActionLabel: string;
  findShortcutLabel?: string | undefined;
  closeTerminalActionLabel: string;
  closeShortcutLabel?: string | undefined;
  onTerminalRenameDraftChange: (value: string) => void;
  onStartTerminalRename: (terminalId: string) => void;
  onCommitTerminalRename: () => void;
  onCancelTerminalRename: () => void;
  onResetTerminalRename: (terminalId: string) => void;
  onNewTerminalAction: (
    profile?: import("../../lib/terminalProfileLaunch").TerminalProfileLaunch,
  ) => void;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: (terminalId: string) => void;
  expanded?: boolean;
  onToggleExpanded?: (() => void) | undefined;
  onMinimize?: (() => void) | undefined;
}

export function ThreadTerminalDrawerSidebar({
  threadId,
  resolvedTerminalGroups,
  resolvedActiveTerminalId,
  normalizedTerminalIds,
  terminalLabelById,
  editingTerminalId,
  terminalRenameDraft,
  renameInputRef,
  terminalProviderById,
  showGroupHeaders,
  sidebarPinned,
  sidebarPreview,
  onToggleSidebar,
  hasReachedSplitLimit,
  renameTerminalActionLabel,
  splitTerminalActionLabel,
  splitShortcuts,
  closeChoices,
  closeMenuOpen,
  onCloseMenuOpenChange,
  newTerminalActionLabel,
  findShortcutLabel,
  closeTerminalActionLabel,
  closeShortcutLabel,
  onTerminalRenameDraftChange,
  onStartTerminalRename,
  onCommitTerminalRename,
  onCancelTerminalRename,
  onResetTerminalRename,
  onSplitTerminalAction,
  onNewTerminalAction,
  onActiveTerminalChange,
  onCloseTerminal,
  expanded = false,
  onToggleExpanded,
  onMinimize,
}: ThreadTerminalDrawerSidebarProps) {
  const listId = useId();
  const sidebarVisible = sidebarPinned || sidebarPreview;
  const sidebarWidth = onMinimize ? "w-40" : "w-36";
  return (
    <aside
      className={`flex shrink-0 flex-col border border-border/70 bg-muted/10 ${
        sidebarPinned ? sidebarWidth : "order-first border-x-0 border-t-0"
      }`}
    >
      <div
        className={`flex h-[22px] items-stretch justify-end ${sidebarPinned ? "border-b border-border/70" : ""}`}
      >
        <ThreadTerminalDrawerToolbar
          threadId={threadId}
          variant="sidebar"
          terminalList={{
            id: listId,
            visible: sidebarVisible,
            label: sidebarPinned
              ? "Hide terminal list"
              : sidebarPreview
                ? "Pin terminal list open"
                : "Show terminal list",
            onToggle: onToggleSidebar,
          }}
          hasReachedSplitLimit={hasReachedSplitLimit}
          renameTerminalActionLabel={renameTerminalActionLabel}
          splitTerminalActionLabel={splitTerminalActionLabel}
          splitShortcuts={splitShortcuts}
          closeChoices={closeChoices}
          closeMenuOpen={closeMenuOpen}
          onCloseMenuOpenChange={onCloseMenuOpenChange}
          newTerminalActionLabel={newTerminalActionLabel}
          findShortcutLabel={findShortcutLabel}
          closeTerminalActionLabel={closeTerminalActionLabel}
          resolvedActiveTerminalId={resolvedActiveTerminalId}
          onRenameTerminalAction={() => onStartTerminalRename(resolvedActiveTerminalId)}
          onSplitTerminalAction={onSplitTerminalAction}
          onNewTerminalAction={onNewTerminalAction}
          onCloseTerminal={onCloseTerminal}
          expanded={expanded}
          onToggleExpanded={onToggleExpanded}
          onMinimize={onMinimize}
        />
      </div>

      <div
        id={listId}
        data-terminal-list
        hidden={!sidebarVisible}
        className={`min-h-0 flex-1 overflow-y-auto px-1 py-1 ${
          sidebarPreview
            ? `absolute bottom-0 right-0 top-[22px] z-10 border border-border/70 bg-[var(--app-shell-pane-fill)] ${sidebarWidth}`
            : ""
        }`}
      >
        {resolvedTerminalGroups.map((terminalGroup, groupIndex) => {
          const isGroupActive = terminalGroup.terminalIds.includes(resolvedActiveTerminalId);
          const groupActiveTerminalId = isGroupActive
            ? resolvedActiveTerminalId
            : (terminalGroup.terminalIds[0] ?? resolvedActiveTerminalId);

          return (
            <div key={terminalGroup.id} className="pb-0.5">
              {showGroupHeaders && (
                <button
                  type="button"
                  className={`flex w-full items-center rounded px-1 py-0.5 text-[10px] uppercase tracking-[0.08em] ${
                    isGroupActive
                      ? "bg-accent/70 text-foreground"
                      : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                  }`}
                  onClick={() => onActiveTerminalChange(groupActiveTerminalId)}
                >
                  {terminalGroup.terminalIds.length > 1
                    ? `Split ${groupIndex + 1}`
                    : `Terminal ${groupIndex + 1}`}
                </button>
              )}

              <div className={showGroupHeaders ? "ml-1 border-l border-border/60 pl-1.5" : ""}>
                {terminalGroup.terminalIds.map((terminalId) => {
                  const isActive = terminalId === resolvedActiveTerminalId;
                  const terminalProvider = terminalProviderById[terminalId] ?? null;
                  const ProviderIcon = terminalProvider
                    ? terminalAgentIcon(terminalProvider)
                    : null;
                  const closeTerminalLabel = `Close ${
                    terminalLabelById.get(terminalId) ?? "terminal"
                  }${isActive && closeShortcutLabel ? ` (${closeShortcutLabel})` : ""}`;

                  return (
                    <div
                      key={terminalId}
                      className={`group flex items-center gap-1 rounded px-1 py-0.5 text-[11px] ${
                        isActive
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                      }`}
                    >
                      {showGroupHeaders && (
                        <span className="text-[10px] text-muted-foreground/80">└</span>
                      )}
                      {editingTerminalId === terminalId ? (
                        <ThreadTerminalDrawerRenameEditor
                          value={terminalRenameDraft}
                          placeholder={terminalLabelById.get(terminalId) ?? "Terminal"}
                          onChange={onTerminalRenameDraftChange}
                          onCommit={onCommitTerminalRename}
                          onCancel={onCancelTerminalRename}
                          onReset={() => onResetTerminalRename(terminalId)}
                          autoFocus
                          inputRef={renameInputRef}
                          className="min-w-0 flex-1"
                        />
                      ) : (
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-1 text-left"
                          onClick={() => onActiveTerminalChange(terminalId)}
                          onDoubleClick={() => onStartTerminalRename(terminalId)}
                        >
                          {ProviderIcon ? (
                            <ProviderIcon className="size-3 shrink-0 animate-breathe motion-reduce:animate-none" />
                          ) : (
                            <TerminalSquare className="size-3 shrink-0" />
                          )}
                          <span className="truncate">
                            {terminalLabelById.get(terminalId) ?? "Terminal"}
                            {threadId && (
                              <TerminalLifecycleLabel threadId={threadId} terminalId={terminalId} />
                            )}
                            {threadId && (
                              <TerminalAgentStatusLabel
                                threadId={threadId}
                                terminalId={terminalId}
                              />
                            )}
                          </span>
                        </button>
                      )}
                      {editingTerminalId !== terminalId && normalizedTerminalIds.length > 1 && (
                        <Popover>
                          <PopoverTrigger
                            openOnHover
                            render={
                              <button
                                type="button"
                                className="inline-flex size-3.5 items-center justify-center rounded text-xs font-medium leading-none text-muted-foreground opacity-0 transition hover:bg-accent hover:text-foreground group-hover:opacity-100"
                                onClick={() => onCloseTerminal(terminalId)}
                                aria-label={closeTerminalLabel}
                              />
                            }
                          >
                            <XIcon className="size-2.5" />
                          </PopoverTrigger>
                          <PopoverPopup
                            tooltipStyle
                            side="bottom"
                            sideOffset={6}
                            align="center"
                            className="pointer-events-none select-none"
                          >
                            {closeTerminalLabel}
                          </PopoverPopup>
                        </Popover>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
