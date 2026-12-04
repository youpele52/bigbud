import { useTerminalSurfaceShortcuts } from "./useTerminalSurfaceShortcuts";
import { terminalActionLabels } from "./terminalActionLabels";
import type { ThreadTerminalDrawerProps } from "./ThreadTerminalDrawer.types";
import type { TerminalProfileLaunch } from "../../lib/terminalProfileLaunch";
import { useCallback, useMemo, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import { MAX_TERMINALS_PER_GROUP } from "../../models/types";
import { ThreadTerminalDrawerSidebar } from "./ThreadTerminalDrawerSidebar";
import { ThreadTerminalDrawerFloatingActions } from "./ThreadTerminalDrawerFloatingActions";
import { ThreadTerminalDrawerRenameEditor } from "./ThreadTerminalDrawerRenameEditor";
import { useThreadTerminalDrawerResize } from "./ThreadTerminalDrawer.resize";
import { ThreadTerminalDrawerViewport } from "./ThreadTerminalDrawerViewport";
import { resolveTerminalGroups } from "./ThreadTerminalDrawer.groups";
import { useTerminalList } from "./ThreadTerminalDrawer.list";
import { buildTerminalLabelMap } from "./terminalDisplay";
import { useTerminalStateStore, terminalEventBufferKey } from "../../stores/terminal";
import { TerminalTransportOutcomeNotice } from "./TerminalTransportOutcomeNotice";
import { TerminalRecoveryReplacementNotice } from "./TerminalRecoveryReplacementNotice";

// Re-export pure utilities consumed by tests and other modules
export {
  resolveTerminalSelectionActionPosition,
  selectPendingTerminalEventEntries,
  selectTerminalEventEntriesAfterSnapshot,
  shouldHandleTerminalSelectionMouseUp,
  terminalSelectionActionDelayForClickCount,
} from "./ThreadTerminalDrawer.logic";

function cleanTerminalIds(terminalIds: readonly string[]): string[] {
  return [...new Set(terminalIds.map((id) => id.trim()).filter((id) => id.length > 0))];
}

/**
 * Renders nothing for an empty pane list: a surface with no panes has no terminal, and mounting
 * a viewport for an invented id would spawn one (for example during the close animation).
 */
export default function ThreadTerminalDrawer(props: ThreadTerminalDrawerProps) {
  if (cleanTerminalIds(props.terminalIds).length === 0) return null;
  return <ThreadTerminalDrawerBody {...props} />;
}

function ThreadTerminalDrawerBody({
  threadId,
  executionTargetId,
  cwd,
  worktreePath,
  runtimeEnv,
  visible = true,
  height,
  terminalIds,
  activeTerminalId,
  terminalGroups,
  activeTerminalGroupId,
  focusRequestId,
  onSplitTerminal,
  onNewTerminal,
  newShortcutLabel,
  splitShortcutLabel,
  closeShortcutLabel,
  onActiveTerminalChange,
  onCloseTerminal,
  onHeightChange,
  onAddTerminalContext,
  keybindings,
  terminalBaseLabel,
  terminalLabelOverrides,
  terminalProviderById,
  mode = "drawer",
  fillAvailableSpace = false,
  onToggleExpanded,
  onMinimize,
  onSetTerminalLabelOverride,
  onClearTerminalLabelOverride,
}: ThreadTerminalDrawerProps) {
  const {
    drawerHeight,
    resizeEpoch,
    handleResizePointerDown,
    handleResizePointerMove,
    handleResizePointerEnd,
  } = useThreadTerminalDrawerResize({
    height,
    threadId,
    visible,
    onHeightChange,
  });

  // The wrapper guarantees at least one pane.
  const normalizedTerminalIds = useMemo(() => cleanTerminalIds(terminalIds), [terminalIds]);

  const resolvedActiveTerminalId = normalizedTerminalIds.includes(activeTerminalId)
    ? activeTerminalId
    : (normalizedTerminalIds[0] ?? "");

  const transportOutcome = useTerminalStateStore(
    (state) =>
      state.terminalTransportOutcomesByKey[
        terminalEventBufferKey(threadId, resolvedActiveTerminalId)
      ],
  );
  const recoveryReplacement = useTerminalStateStore(
    (state) =>
      state.terminalRecoveryReplacementsByKey[
        terminalEventBufferKey(threadId, resolvedActiveTerminalId)
      ],
  );
  const resolvedTerminalGroups = useMemo(
    () => resolveTerminalGroups(normalizedTerminalIds, resolvedActiveTerminalId, terminalGroups),
    [normalizedTerminalIds, resolvedActiveTerminalId, terminalGroups],
  );

  const resolvedActiveGroupIndex = useMemo(() => {
    const indexById = resolvedTerminalGroups.findIndex(
      (terminalGroup) => terminalGroup.id === activeTerminalGroupId,
    );
    if (indexById >= 0) return indexById;
    const indexByTerminal = resolvedTerminalGroups.findIndex((terminalGroup) =>
      terminalGroup.terminalIds.includes(resolvedActiveTerminalId),
    );
    return indexByTerminal >= 0 ? indexByTerminal : 0;
  }, [activeTerminalGroupId, resolvedActiveTerminalId, resolvedTerminalGroups]);

  const visibleTerminalIds = resolvedTerminalGroups[resolvedActiveGroupIndex]?.terminalIds ?? [
    resolvedActiveTerminalId,
  ];
  const hasTerminalSidebar = normalizedTerminalIds.length > 1;
  const list = useTerminalList(visible && hasTerminalSidebar);
  const sidebarCollapsed = hasTerminalSidebar && !list.pinned;
  const showGroupHeaders =
    resolvedTerminalGroups.length > 1 ||
    resolvedTerminalGroups.some((terminalGroup) => terminalGroup.terminalIds.length > 1);
  const hasReachedSplitLimit = visibleTerminalIds.length >= MAX_TERMINALS_PER_GROUP;
  const terminalDefaultLabelById = useMemo(
    () => buildTerminalLabelMap(normalizedTerminalIds, terminalBaseLabel),
    [normalizedTerminalIds, terminalBaseLabel],
  );
  const terminalLabelById = useMemo(
    () => buildTerminalLabelMap(normalizedTerminalIds, terminalBaseLabel, terminalLabelOverrides),
    [normalizedTerminalIds, terminalBaseLabel, terminalLabelOverrides],
  );
  const [editingTerminalId, setEditingTerminalId] = useState<string | null>(null);
  const [terminalRenameDraft, setTerminalRenameDraft] = useState("");
  const [closeMenuOpen, setCloseMenuOpen] = useState(false);
  const closeChoices = normalizedTerminalIds.map((id) => ({
    id,
    label: terminalLabelById.get(id) ?? "Terminal",
    show: () => onActiveTerminalChange(id),
  }));
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameTerminalActionLabel = "Rename Terminal";
  const {
    splitTerminalActionLabel,
    splitShortcuts,
    newTerminalActionLabel,
    closeTerminalActionLabel,
    closeShortcutLabel: resolvedCloseShortcutLabel,
    findShortcutLabel,
  } = terminalActionLabels({
    keybindings,
    hasReachedSplitLimit,
    splitShortcutLabel,
    closeShortcutLabel,
    newShortcutLabel,
  });
  const onSplitTerminalAction = useCallback(
    (direction?: import("../../lib/terminalSplitLayout").TerminalSplitDirection) => {
      if (hasReachedSplitLimit) return;
      onSplitTerminal(direction);
    },
    [hasReachedSplitLimit, onSplitTerminal],
  );
  const onNewTerminalAction = useCallback(
    (profile?: TerminalProfileLaunch) => {
      onNewTerminal(profile);
    },
    [onNewTerminal],
  );
  const surface = useRef<HTMLElement | null>(null);
  useTerminalSurfaceShortcuts({
    surface,
    keybindings,
    activeTerminalId: resolvedActiveTerminalId,
    terminalIds: normalizedTerminalIds,
    openCloseMenu: () => setCloseMenuOpen(true),
    split: onSplitTerminalAction,
    create: onNewTerminalAction,
    close: onCloseTerminal,
  });
  const onStartTerminalRename = useCallback(
    (terminalId: string) => {
      setEditingTerminalId(terminalId);
      setTerminalRenameDraft(terminalLabelById.get(terminalId) ?? "");
    },
    [terminalLabelById],
  );
  const onCancelTerminalRename = useCallback(() => {
    setEditingTerminalId(null);
    setTerminalRenameDraft("");
    renameInputRef.current = null;
  }, []);
  const onCommitTerminalRename = useCallback(() => {
    if (!editingTerminalId) {
      return;
    }
    const trimmedDraft = terminalRenameDraft.trim();
    const defaultLabel = terminalDefaultLabelById.get(editingTerminalId)?.trim() ?? "Terminal";
    if (trimmedDraft.length === 0 || trimmedDraft === defaultLabel) {
      onClearTerminalLabelOverride(editingTerminalId);
    } else {
      onSetTerminalLabelOverride(editingTerminalId, trimmedDraft);
    }
    onCancelTerminalRename();
  }, [
    editingTerminalId,
    onCancelTerminalRename,
    onClearTerminalLabelOverride,
    onSetTerminalLabelOverride,
    terminalDefaultLabelById,
    terminalRenameDraft,
  ]);
  const onResetTerminalRename = useCallback(
    (terminalId: string) => {
      onClearTerminalLabelOverride(terminalId);
      if (editingTerminalId === terminalId) {
        onCancelTerminalRename();
      }
    },
    [editingTerminalId, onCancelTerminalRename, onClearTerminalLabelOverride],
  );
  const onRenameInputMount = useCallback((element: HTMLInputElement | null) => {
    if (element && renameInputRef.current !== element) {
      renameInputRef.current = element;
      element.focus();
      element.select();
      return;
    }
    if (element === null && renameInputRef.current !== null) {
      renameInputRef.current = null;
    }
  }, []);

  return (
    <aside
      ref={surface}
      data-terminal-surface={mode}
      className={cn(
        "thread-terminal-drawer relative flex min-w-0 shrink-0 flex-col overflow-hidden bg-[var(--app-shell-pane-fill)]",
        mode === "panel" || fillAvailableSpace ? "h-full" : "border-t border-border/80",
      )}
      style={mode === "drawer" && !fillAvailableSpace ? { height: `${drawerHeight}px` } : undefined}
    >
      {mode === "drawer" && !fillAvailableSpace && (
        <div
          data-terminal-resize-handle
          className="absolute inset-x-0 top-0 z-20 h-1.5 cursor-row-resize"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
        />
      )}

      {!hasTerminalSidebar && (
        <ThreadTerminalDrawerFloatingActions
          threadId={threadId}
          expanded={fillAvailableSpace}
          onToggleExpanded={mode === "drawer" ? onToggleExpanded : undefined}
          onMinimize={mode === "drawer" ? onMinimize : undefined}
          hasReachedSplitLimit={hasReachedSplitLimit}
          renameTerminalActionLabel={renameTerminalActionLabel}
          splitTerminalActionLabel={splitTerminalActionLabel}
          splitShortcuts={splitShortcuts}
          newTerminalActionLabel={newTerminalActionLabel}
          findShortcutLabel={findShortcutLabel}
          closeTerminalActionLabel={closeTerminalActionLabel}
          closeChoices={closeChoices}
          closeMenuOpen={closeMenuOpen}
          onCloseMenuOpenChange={setCloseMenuOpen}
          resolvedActiveTerminalId={resolvedActiveTerminalId}
          onRenameTerminalAction={() => onStartTerminalRename(resolvedActiveTerminalId)}
          onSplitTerminalAction={onSplitTerminalAction}
          onNewTerminalAction={onNewTerminalAction}
          onCloseTerminal={onCloseTerminal}
        />
      )}

      {(!hasTerminalSidebar || sidebarCollapsed) && editingTerminalId && (
        <div className="pointer-events-none absolute left-1/2 top-2 z-20 max-w-[min(24rem,calc(100%-8rem))] -translate-x-1/2">
          <ThreadTerminalDrawerRenameEditor
            value={terminalRenameDraft}
            placeholder={terminalLabelById.get(editingTerminalId) ?? "Terminal"}
            onChange={setTerminalRenameDraft}
            onCommit={onCommitTerminalRename}
            onCancel={onCancelTerminalRename}
            onReset={() => onResetTerminalRename(editingTerminalId)}
            autoFocus
            inputRef={onRenameInputMount}
            className="pointer-events-auto"
          />
        </div>
      )}

      <div className="min-h-0 w-full flex-1">
        <div
          className={`relative flex h-full min-h-0 ${sidebarCollapsed ? "flex-col" : hasTerminalSidebar ? "gap-1.5" : ""}`}
          onPointerMove={list.onPointerMove}
          onPointerLeave={list.dismissPreview}
        >
          <div
            className="flex min-h-0 min-w-0 flex-1 flex-col"
            data-terminal-list-edge
            onKeyDownCapture={list.dismissPreview}
            onInputCapture={list.dismissPreview}
          >
            {recoveryReplacement ? (
              <TerminalRecoveryReplacementNotice replacement={recoveryReplacement} />
            ) : null}
            {executionTargetId && transportOutcome ? (
              <TerminalTransportOutcomeNotice
                executionTargetId={executionTargetId}
                outcome={transportOutcome}
              />
            ) : null}
            <div className="min-h-0 flex-1">
              <ThreadTerminalDrawerViewport
                threadId={threadId}
                executionTargetId={executionTargetId}
                cwd={cwd}
                worktreePath={worktreePath}
                runtimeEnv={runtimeEnv}
                visible={visible}
                surface={mode}
                visibleTerminalIds={visibleTerminalIds}
                splitLayout={resolvedTerminalGroups[resolvedActiveGroupIndex]?.layout}
                resolvedActiveTerminalId={resolvedActiveTerminalId}
                terminalLabelById={terminalLabelById}
                focusRequestId={focusRequestId}
                resizeEpoch={resizeEpoch}
                drawerHeight={drawerHeight}
                keybindings={keybindings}
                onActiveTerminalChange={onActiveTerminalChange}
                onCloseTerminal={onCloseTerminal}
                onAddTerminalContext={onAddTerminalContext}
              />
            </div>
          </div>

          {hasTerminalSidebar && (
            <ThreadTerminalDrawerSidebar
              threadId={threadId}
              expanded={fillAvailableSpace}
              onToggleExpanded={mode === "drawer" ? onToggleExpanded : undefined}
              onMinimize={mode === "drawer" ? onMinimize : undefined}
              resolvedTerminalGroups={resolvedTerminalGroups}
              resolvedActiveTerminalId={resolvedActiveTerminalId}
              normalizedTerminalIds={normalizedTerminalIds}
              terminalLabelById={terminalLabelById}
              editingTerminalId={sidebarCollapsed ? null : editingTerminalId}
              sidebarPinned={list.pinned}
              sidebarPreview={list.preview}
              onToggleSidebar={list.toggle}
              terminalRenameDraft={terminalRenameDraft}
              renameInputRef={onRenameInputMount}
              terminalProviderById={terminalProviderById}
              showGroupHeaders={showGroupHeaders}
              hasReachedSplitLimit={hasReachedSplitLimit}
              renameTerminalActionLabel={renameTerminalActionLabel}
              splitTerminalActionLabel={splitTerminalActionLabel}
              splitShortcuts={splitShortcuts}
              newTerminalActionLabel={newTerminalActionLabel}
              findShortcutLabel={findShortcutLabel}
              closeTerminalActionLabel={closeTerminalActionLabel}
              closeChoices={closeChoices}
              closeMenuOpen={closeMenuOpen}
              onCloseMenuOpenChange={setCloseMenuOpen}
              closeShortcutLabel={resolvedCloseShortcutLabel ?? undefined}
              onTerminalRenameDraftChange={setTerminalRenameDraft}
              onStartTerminalRename={onStartTerminalRename}
              onCommitTerminalRename={onCommitTerminalRename}
              onCancelTerminalRename={onCancelTerminalRename}
              onResetTerminalRename={onResetTerminalRename}
              onSplitTerminalAction={onSplitTerminalAction}
              onNewTerminalAction={onNewTerminalAction}
              onActiveTerminalChange={onActiveTerminalChange}
              onCloseTerminal={onCloseTerminal}
            />
          )}
        </div>
      </div>
    </aside>
  );
}
