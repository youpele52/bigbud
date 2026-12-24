import type { Terminal } from "@xterm/xterm";
import type { TerminalSessionSnapshot } from "@bigbud/contracts/workspace/terminal.ts";
import { useEffect, useRef, useState } from "react";
import { readNativeApi } from "../../rpc/nativeApi";
import {
  terminalDeliveryFailure,
  type TerminalDeliveryFailure,
} from "./TerminalViewport.deliveryFailure";
import { useTerminalTheme } from "./TerminalViewport.theme";
import { refreshTerminalViewportDelivery } from "./TerminalViewport.delivery";
import { makeTerminalViewportDeliveryFactory } from "./TerminalViewport.session.delivery";
import { applyTerminalViewportSnapshot } from "./TerminalViewport.session.snapshot.ts";
import { createTerminalViewportOutput } from "./TerminalViewport.output";
import { useTerminalTypography } from "./TerminalViewport.typography";
import type { TerminalFontController } from "./TerminalFontController";
import type { TerminalRendererState } from "./TerminalRendererController";
import { attachTerminalViewportInput } from "./TerminalViewport.input";
import { createTerminalView, type TerminalView } from "./TerminalViewport.view";
import { useTerminalViewFind, useTerminalViewSettings } from "./TerminalViewport.viewState";
import { makeTerminalLinkRegistrar } from "./TerminalViewport.links";
import { clearSelectionAction } from "./TerminalViewport.selection.action.ts";
import {
  fitAndResizeServerTerminal,
  openTerminalSession,
  releaseTerminalViewRefs,
} from "./TerminalViewport.session.helpers";
import { attachTerminalSelection } from "./TerminalViewport.selection";
import { makeTerminalRestartAction } from "./TerminalViewport.restart";
import { registerTerminalProfileRestart } from "./TerminalProfilePicker.restart";
import { TerminalSetupCleanup } from "./TerminalSetupCleanup";
import { makeTerminalStartupRecovery } from "./TerminalViewport.startup";
import { recordTerminalProfileSnapshot } from "./TerminalViewport.profile";
import { prepareTerminalRestartDelivery } from "./TerminalViewport.restart.recovery";
import { subscribeTerminalLifecycleRefresh } from "./terminalLifecycle.recovery";
import type { UseTerminalViewportSessionInput } from "./TerminalViewport.session.types";
import {
  readTerminalLifecycle,
  useTerminalLifecycle,
} from "../../stores/terminal/terminalLifecycle.store";

export function useTerminalViewportSession(input: UseTerminalViewportSessionInput) {
  const lifecycle = useTerminalLifecycle(input.threadId, input.terminalId);
  const [inputEnabled, setInputEnabled] = useState(false);
  // The failure's text plus any structured SSH details, for the status toast's "Show details".
  const [deliveryFailure, setDeliveryError] = useState<TerminalDeliveryFailure | null>(null);
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const [liveAttachCount, setLiveAttachCount] = useState(0);
  const [startupPending, setStartupPending] = useState(true);
  const [startupFailed, setStartupFailed] = useState(false);
  const [directoryNotice, setDirectoryNotice] = useState<string | null>(null);
  const [rendering, setRendering] = useState<TerminalRendererState>({ mode: "dom", reason: null });
  const viewRef = useRef<TerminalView | null>(null);
  // A certified-dead write pipeline remounts the emulator; the PTY keeps running.
  const [viewEpoch, setViewEpoch] = useState(0);
  const find = useTerminalViewFind(viewRef, input);
  const { open: openFind, close: closeFind } = find;
  const fontControllerRef = useRef<TerminalFontController | null>(null);
  const retryDeliveryRef = useRef<() => void>(() => undefined);
  const restartDeliveryRef = useRef<() => void>(() => undefined);
  const resyncDeliveryRef = useRef<() => void>(() => undefined);
  const latestInputRef = useRef(input);
  latestInputRef.current = input;

  useEffect(() => {
    const mount = input.containerRef.current;
    if (!mount) return;

    const readTerminalLabel = () => latestInputRef.current.readTerminalLabel();
    const onAddTerminalContext: typeof input.onAddTerminalContext = (selection) =>
      latestInputRef.current.onAddTerminalContext(selection);
    const onRequestTerminalAnnotation: typeof input.onRequestTerminalAnnotation = (request) =>
      latestInputRef.current.onRequestTerminalAnnotation(request);
    const selectionActionTimerRef = input.selectionActionTimerRef;
    const selectionActionOpenRef = input.selectionActionOpenRef;
    const terminalRef = input.terminalRef;
    const fitAddonRef = input.fitAddonRef;
    const clearSelectionActionState = () =>
      clearSelectionAction({
        selectionActionRequestIdRef: input.selectionActionRequestIdRef,
        selectionActionTimerRef: input.selectionActionTimerRef,
      });

    let disposed = false;
    setDeliveryError(null);
    setHistoryUnavailable(false);
    setRendering({ mode: "dom", reason: null });
    const view = createTerminalView({
      mount,
      settings: latestInputRef.current,
      threadId: input.threadId,
      terminalId: input.terminalId,
      executionTargetId: input.executionTargetId,
      onRendering: setRendering,
    });
    const { terminal, fitAddon, instrumentation, fontController } = view;
    viewRef.current = view;
    input.terminalRef.current = terminal;
    input.fitAddonRef.current = fitAddon;
    fontControllerRef.current = fontController;
    const releaseView = () =>
      releaseTerminalViewRefs(view, { viewRef, fontControllerRef, terminalRef, fitAddonRef });

    const api = readNativeApi();
    if (!api) {
      releaseView();
      return;
    }

    // Failed setup never returns effect cleanup; release resources before the boundary reloads.
    const partialCleanups = new TerminalSetupCleanup();
    try {
      const output = createTerminalViewportOutput({
        lifecycle: instrumentation.lifecycle,
        threadId: input.threadId,
        terminalId: input.terminalId,
        receive: (event) => delivery.intake.receive(event),
        receiveScreen: (screen) => delivery.intake.acceptScreen(screen),
        // Output parked during hydration is not parsed yet; counting it keeps the server window shut.
        outstanding: () =>
          delivery.writeBatcher.outstandingCredit + delivery.intake.pendingOutputChars,
        onResync: () => resyncDeliveryRef.current(),
      });
      instrumentation.bindStream(output.diagnostics);
      partialCleanups.add(() => output.unsubscribe());
      const createDelivery = makeTerminalViewportDeliveryFactory({
        view,
        terminalRef,
        input: {
          hasHandledExitRef: input.hasHandledExitRef,
          dropPathModeRef: input.dropPathModeRef,
        },
        readInput: () => latestInputRef.current,
        disposed: () => disposed,
        clearSelectionAction: clearSelectionActionState,
        onSnapshot: (snapshot) => onSnapshot(snapshot),
        output,
        // The screen is painted at the host's grid; fitting now resizes the PTY to this view.
        onScreenApplied: () =>
          fitAndResizeServerTerminal({
            containerRef: input.containerRef,
            terminalRef,
            fitAddonRef,
            threadId: input.threadId,
            terminalId: input.terminalId,
          }),
        setInputEnabled,
        setHistoryUnavailable,
        setDeliveryError,
        onLiveAttach: () => setLiveAttachCount((count) => count + 1),
        onStalled: () => setViewEpoch((epoch) => epoch + 1),
      });
      let delivery = createDelivery();
      partialCleanups.add(() => delivery.dispose());
      const writeNotice = (target: Terminal, message: string) => {
        if (!disposed) delivery.writeBatcher.write(target, `\r\n[terminal] ${message}\r\n`);
      };
      const registerLinks = makeTerminalLinkRegistrar(terminal, {
        terminalRef,
        api,
        writeNotice,
      });
      let terminalLinksDisposable = registerLinks({
        cwd: input.cwd,
        executionTargetId: input.executionTargetId,
        worktreePath: input.worktreePathRef.current,
      });
      partialCleanups.add(() => terminalLinksDisposable.dispose());
      const viewInput = attachTerminalViewportInput({
        terminal,
        terminalRef: input.terminalRef,
        threadId: input.threadId,
        terminalId: input.terminalId,
        keybindingsRef: input.keybindingsRef,
        api,
        acceptsInput: () =>
          !disposed &&
          delivery.intake.acceptsInput &&
          !readTerminalLifecycle(input.threadId, input.terminalId),
        markInput: instrumentation.markInput,
        writeNotice,
        tuiWheelMultiplier: view.addons.tuiWheelMultiplier,
        onFind: () => openFind(),
        dropPathModeRef: input.dropPathModeRef,
        observers: view.inputObservers,
      });
      partialCleanups.add(() => viewInput.dispose());
      const disposeSelection = attachTerminalSelection({
        containerRef: input.containerRef,
        terminalRef: input.terminalRef,
        terminalId: input.terminalId,
        selectionPointerRef: input.selectionPointerRef,
        selectionActionOpenRef: input.selectionActionOpenRef,
        selectionActionRequestIdRef: input.selectionActionRequestIdRef,
        selectionActionTimerRef: input.selectionActionTimerRef,
        selectionGestureActiveRef: input.selectionGestureActiveRef,
        terminal,
        mount,
        disposed: () => disposed,
        clearSelectionAction: clearSelectionActionState,
        onAddTerminalContext,
        onRequestTerminalAnnotation,
        readTerminalLabel,
      });
      partialCleanups.add(disposeSelection);
      const subscribe = () => output.subscribe();

      let hasRunningSnapshot = false;
      let lastSnapshot: TerminalSessionSnapshot | null = null;
      const onSnapshot = (snapshot: TerminalSessionSnapshot) => {
        const running = applyTerminalViewportSnapshot({
          snapshot,
          recordProfileSnapshot: recordTerminalProfileSnapshot,
          onRestorableChange: latestInputRef.current.onRestorableChange,
          dropPathModeRef: input.dropPathModeRef,
          replaceLinks: (next) => {
            terminalLinksDisposable.dispose();
            terminalLinksDisposable = registerLinks(next);
          },
          setStartupPending,
          setStartupFailed,
          setHistoryUnavailable,
          setDirectoryNotice,
          acceptsInput: delivery.intake.acceptsInput,
        });
        if (running === null) return false;
        lastSnapshot = snapshot;
        hasRunningSnapshot = running;
      };
      const unsubscribeRefresh = subscribeTerminalLifecycleRefresh(
        input.threadId,
        input.terminalId,
        () => startup.invalidate(),
        (snapshot) =>
          refreshTerminalViewportDelivery(
            lastSnapshot && lastSnapshot.updatedAt > snapshot.updatedAt ? lastSnapshot : snapshot,
            {
              disposed: () => disposed,
              readDelivery: () => delivery,
              replaceDelivery,
              subscribe,
              onSnapshot,
              refreshSnapshot: () =>
                api.terminal.snapshot!({ threadId: input.threadId, terminalId: input.terminalId }),
            },
          ),
      );
      partialCleanups.add(unsubscribeRefresh);
      const startup = makeTerminalStartupRecovery({
        open: (superseded, attachOnly, evict) => {
          const owner = delivery;
          return openTerminalSession({
            ...(evict ? { evict } : {}),
            disposed: () => disposed || superseded() || delivery !== owner,
            terminalRef: input.terminalRef,
            fitAddonRef: input.fitAddonRef,
            intake: owner.intake,
            attachOnly: () =>
              attachOnly || Boolean(readTerminalLifecycle(input.threadId, input.terminalId)),
            beforeOpen: subscribe,
            threadId: input.threadId,
            terminalId: input.terminalId,
            surface: latestInputRef.current.surface,
            onReplacement: () => {
              setStartupPending(false);
              setStartupFailed(true);
            },
            executionTargetId: input.executionTargetId,
            cwd: input.cwd,
            runtimeEnv: input.runtimeEnv,
            worktreePathRef: input.worktreePathRef,
            dropPathModeRef: input.dropPathModeRef,
            waitForTypography: () => fontController.whenReady(),
            onSnapshot,
            autoFocusRef: input.autoFocusRef,
            containerRef: input.containerRef,
          });
        },
        onFailure: (err) => {
          if (disposed) return;
          setStartupPending(false);
          setStartupFailed(!hasRunningSnapshot);
          delivery.intake.pause(err instanceof Error ? err : new Error("Failed to open terminal"));
        },
        onLimitCancelled: () => latestInputRef.current.onSessionExited(),
      });
      const replaceDelivery = (keepSubscription = false) => {
        startup.invalidate();
        delivery.dispose();
        if (!keepSubscription) output.unsubscribe();
        setDeliveryError(null);
        setStartupPending(!hasRunningSnapshot);
        setStartupFailed(false);
        delivery = createDelivery();
        input.hasHandledExitRef.current = false;
        return delivery;
      };
      retryDeliveryRef.current = () => {
        if (disposed || !delivery.writeBatcher.isStopped) return;
        replaceDelivery();
        void startup.run(hasRunningSnapshot);
      };
      // Reconnect or server overflow: replay the snapshot instead of rendering with a gap.
      resyncDeliveryRef.current = () => {
        if (disposed || delivery.writeBatcher.isStopped) return;
        replaceDelivery();
        void startup.run(hasRunningSnapshot);
      };
      const restart = makeTerminalRestartAction({
        api,
        terminal,
        readSnapshot: () => lastSnapshot,
        disposed: () => disposed,
        prepare: (isCurrent) =>
          prepareTerminalRestartDelivery(subscribe, () => replaceDelivery(true), isCurrent),
        isCurrent: (owner) => delivery === owner,
        onSnapshot,
        onFailure: (error) => {
          setHistoryUnavailable(true);
          setDeliveryError(terminalDeliveryFailure(error));
        },
      });
      restartDeliveryRef.current = restart;
      const unregisterRestart = registerTerminalProfileRestart(
        input.threadId,
        input.terminalId,
        restart,
      );
      partialCleanups.add(unregisterRestart);
      void startup.run();

      return () => {
        disposed = true;
        unregisterRestart();
        unsubscribeRefresh();
        clearSelectionActionState();
        retryDeliveryRef.current = () => undefined;
        resyncDeliveryRef.current = () => undefined;
        restartDeliveryRef.current = () => undefined;
        delivery.dispose();
        selectionActionOpenRef.current = false;
        output.unsubscribe();
        startup.invalidate();
        viewInput.dispose();
        disposeSelection();
        terminalLinksDisposable.dispose();
        if (selectionActionTimerRef.current !== null) {
          window.clearTimeout(selectionActionTimerRef.current);
        }
        closeFind();
        releaseView();
      };
    } catch (error) {
      disposed = true;
      partialCleanups.dispose();
      releaseView();
      throw error;
    }
  }, [
    input.autoFocusRef,
    input.containerRef,
    input.cwd,
    input.dropPathModeRef,
    input.executionTargetId,
    input.fitAddonRef,
    input.hasHandledExitRef,
    input.keybindingsRef,
    input.runtimeEnv,
    input.selectionActionOpenRef,
    input.selectionActionRequestIdRef,
    input.selectionActionTimerRef,
    input.selectionGestureActiveRef,
    input.selectionPointerRef,
    input.terminalId,
    input.terminalRef,
    input.threadId,
    input.worktreePathRef,
    openFind,
    closeFind,
    viewEpoch,
  ]);
  // Register typography effects after session creation so the initial controller exists.
  useTerminalTypography({ ...input, fontControllerRef, serverReady: inputEnabled });
  useTerminalTheme(input);
  useTerminalViewSettings(viewRef, input);
  return {
    inputEnabled: inputEnabled && !lifecycle,
    deliveryError: deliveryFailure?.message ?? null,
    deliveryErrorDetails: deliveryFailure?.details ?? null,
    historyUnavailable,
    liveAttachCount,
    startupPending,
    startupFailed,
    directoryNotice,
    rendering,
    find: find.state,
    retryGpu: () => viewRef.current?.renderer.retry(),
    retryDelivery: () => retryDeliveryRef.current(),
    restartDelivery: () => restartDeliveryRef.current(),
  };
}
