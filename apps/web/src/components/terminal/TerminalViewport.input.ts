import type { Terminal } from "@xterm/xterm";
import type { MutableRefObject } from "react";
import type { NativeApi, ResolvedKeybindingsConfig, TerminalDropPathMode } from "@bigbud/contracts";
import { useTerminalStateStore } from "../../stores/terminal/terminal.store";
import type { TerminalInputObservers } from "./TerminalViewport.inputObservers";
import { TerminalInputQueue } from "./TerminalInputQueue";
import { TerminalSetupCleanup } from "./TerminalSetupCleanup";
import { attachTerminalKeybindings } from "./TerminalViewport.keybindings";
import { attachTerminalMouseWheelMultiplier } from "./TerminalViewport.wheel";
import { attachTerminalPaste } from "./TerminalViewport.paste";
import { attachTerminalClipboardProtocol } from "./TerminalViewport.clipboardProtocol";
import { attachTerminalVoiceTarget } from "./TerminalViewport.voice";
import { readTerminalLaunch, subscribeTerminalLaunch } from "../../lib/terminalLaunchBinding";
import {
  readTerminalLifecycle,
  useTerminalLifecycleStore,
} from "../../stores/terminal/terminalLifecycle.store";

export interface AttachTerminalViewportInputOptions {
  readonly terminal: Terminal;
  readonly terminalRef: MutableRefObject<Terminal | null>;
  readonly threadId: string;
  readonly terminalId: string;
  readonly keybindingsRef: MutableRefObject<ResolvedKeybindingsConfig>;
  readonly api: NativeApi;
  readonly acceptsInput: () => boolean;
  readonly markInput: () => void;
  readonly writeNotice: (terminal: Terminal, message: string) => void;
  /** Mouse reports per resolved wheel row while a full-screen TUI tracks the mouse. */
  readonly tuiWheelMultiplier: () => number;
  readonly onFind: () => void;
  /** Shell family of the running pane, for pasted and dropped paths. */
  readonly dropPathModeRef: MutableRefObject<TerminalDropPathMode>;
  /** Predictive typing and command suggestions; they observe what the queue was given. */
  readonly observers?: TerminalInputObservers;
}

/**
 * Every byte the view sends to the PTY (typing, paste, TUI wheel reports, shortcut sequences)
 * flows through one ordered queue: one write in flight, the rest coalesced (Orca's input path).
 */
export function attachTerminalViewportInput(options: AttachTerminalViewportInputOptions) {
  const { terminal, api, threadId, terminalId, observers } = options;
  let generation = readTerminalLaunch(threadId, terminalId)?.runtimeGeneration;
  const queue = new TerminalInputQueue(
    (data) =>
      api.terminal.write({
        threadId,
        terminalId,
        data,
        ...(generation ? { expectedGeneration: generation } : {}),
      }),
    (error) => {
      observers?.reset();
      if (options.acceptsInput())
        options.writeNotice(
          terminal,
          error instanceof Error ? error.message : "Terminal write failed",
        );
    },
  );
  const resources = new TerminalSetupCleanup();
  resources.add(() => queue.dispose());
  let resetClipboardProtocol: (() => void) | undefined;
  const syncGeneration = () => {
    const current = readTerminalLaunch(threadId, terminalId)?.runtimeGeneration;
    if (current === generation) return;
    // An external restart can replace the shell without a local lifecycle operation.
    queue.clear();
    observers?.reset();
    resetClipboardProtocol?.();
    generation = current;
  };
  try {
    resources.add(subscribeTerminalLaunch(syncGeneration));
    resources.add(
      useTerminalLifecycleStore.subscribe(() => {
        if (!readTerminalLifecycle(threadId, terminalId)) return;
        queue.clear();
        observers?.reset();
      }),
    );
    const admit = (hasData: boolean) => {
      syncGeneration();
      if (!options.acceptsInput() || readTerminalLifecycle(threadId, terminalId)) return false;
      if (hasData) useTerminalStateStore.getState().markTerminalAgentActive(threadId, terminalId);
      options.markInput();
      return true;
    };
    const admitInput = () => admit(true);
    const send = (data: string) => {
      if (!admit(data.length > 0)) return;
      queue.enqueue(data);
      if (data.length > 0) observers?.input(data);
    };
    if (observers) resources.add(observers.connect({ api, send, queueIdle: () => queue.idle }));
    const dataDisposable = terminal.onData(send);
    resources.add(() => dataDisposable.dispose());
    attachTerminalMouseWheelMultiplier(terminal, {
      getTuiMouseWheelMultiplier: options.tuiWheelMultiplier,
    });
    const clipboardProtocol = attachTerminalClipboardProtocol({
      terminal,
      // Replies to the program are terminal reports, not user activity.
      reply: (data) => {
        syncGeneration();
        if (!options.acceptsInput() || readTerminalLifecycle(threadId, terminalId)) return;
        queue.enqueue(data);
        observers?.reset();
      },
    });
    resources.add(() => clipboardProtocol.dispose());
    resetClipboardProtocol = clipboardProtocol.reset;
    resources.add(
      attachTerminalPaste({
        terminal,
        api,
        threadId,
        terminalId,
        enqueueDeferred: (data, timeoutMs) => {
          observers?.interrupt();
          queue.enqueueDeferred(data, timeoutMs);
        },
        admitInput,
        readDropPathMode: () => options.dropPathModeRef.current,
        writeNotice: (message) => options.writeNotice(terminal, message),
        onPasteGesture: (gesture) => clipboardProtocol.onPasteGesture(gesture),
      }),
    );
    resources.add(attachTerminalVoiceTarget({ terminal, threadId, terminalId, admitInput }));
    attachTerminalKeybindings({
      terminal,
      terminalRef: options.terminalRef,
      threadId,
      terminalId,
      keybindingsRef: options.keybindingsRef,
      api,
      acceptsInput: options.acceptsInput,
      writeNotice: options.writeNotice,
      sendInput: send,
      ...(observers ? { onSuggestionKey: observers.tryAccept } : {}),
      onFind: options.onFind,
    });
    return { dispose: () => resources.dispose() };
  } catch (error) {
    resources.dispose();
    throw error;
  }
}
