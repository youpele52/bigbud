/**
 * Command suggestions for one xterm view: a faded rest-of-command after the cursor, from this
 * scope's history, accepted with → or Tab. Input is only observed; nothing is ever run, Enter is
 * never sent, and a failure hides the ghost without touching input or output.
 */
import type { NativeApi, ProviderKind, ThreadId } from "@bigbud/contracts";
import type { Terminal } from "@xterm/xterm";
import { readTerminalLaunch, subscribeTerminalLaunch } from "../../lib/terminalLaunchBinding";
import { useTerminalStateStore } from "../../stores/terminal/terminal.store";
import {
  readTerminalForeground,
  terminalForegroundKey,
  useTerminalForegroundStore,
} from "../../stores/terminal/terminalForeground.store";
import type { TerminalPrediction } from "./TerminalPrediction";
import { resolveTerminalAgentKind } from "./terminalAgentKind.resolve";
import { acceptedSuffix, isAcceptKey, type GhostSnapshot } from "./TerminalSuggestion.accept";
import { isTerminalCommandAiEnabled, TerminalSuggestionAi } from "./TerminalSuggestion.ai";
import { capturedCommand } from "./TerminalSuggestion.capture";
import { watchSuggestionComposition } from "./TerminalSuggestion.composition";
import { classifySuggestionKey } from "./TerminalSuggestion.keys";
import {
  attachSuggestionMarks,
  type SuggestionMark,
  type SuggestionMarks,
} from "./TerminalSuggestion.marks";
import { SuggestionNative } from "./TerminalSuggestion.native";
import { fitGhost, TerminalSuggestionOverlay } from "./TerminalSuggestion.overlay";
import { terminalSuggestionScreen } from "./TerminalSuggestion.screen";
import { SuggestionHistorySync } from "./TerminalSuggestion.sync";
import { SuggestionTracker, type TrackerEvent } from "./TerminalSuggestion.tracker";

export interface TerminalSuggestionSettings {
  readonly terminalCommandHistorySuggestions: boolean;
  readonly terminalCommandSuggestionsWithShellSuggestions: "shell" | "fill-gaps";
  readonly terminalCommandAiSuggestions: boolean;
  /** Provider of `textGenerationModelSelection`, or null when no model is chosen. */
  readonly textGenerationProvider: ProviderKind | null;
  /** Model slug of `textGenerationModelSelection`; a change empties the AI cache. */
  readonly textGenerationModel: string | null;
}

export interface TerminalSuggestionConnection {
  readonly api: Pick<NativeApi, "terminal">;
  /** The view's ordered input path (admission, queue, observers). */
  readonly send: (data: string) => void;
  readonly queueIdle: () => boolean;
}

export interface TerminalSuggestion {
  input(data: string): void;
  interrupt(): void;
  reset(): void;
  /** True when the key accepted the ghost (it must not reach the shell). */
  tryAccept(event: KeyboardEvent): boolean;
  connect(connection: TerminalSuggestionConnection): () => void;
  setSettings(settings: TerminalSuggestionSettings): void;
  dispose(): void;
}

export function attachTerminalSuggestion(
  terminal: Terminal,
  options: {
    readonly threadId: string;
    readonly terminalId: string;
    readonly prediction?: Pick<TerminalPrediction, "hasPending">;
    readonly now?: () => number;
  },
): TerminalSuggestion {
  const { threadId, terminalId } = options;
  const now = options.now ?? (() => performance.now());
  const screen = terminalSuggestionScreen(terminal);
  const tracker = new SuggestionTracker();
  const native = new SuggestionNative();
  const overlay = new TerminalSuggestionOverlay(terminal);
  const disposables: Array<() => void> = [];
  let settings: TerminalSuggestionSettings = {
    terminalCommandHistorySuggestions: false,
    terminalCommandSuggestionsWithShellSuggestions: "shell",
    terminalCommandAiSuggestions: false,
    textGenerationProvider: null,
    textGenerationModel: null,
  };
  let connection: TerminalSuggestionConnection | null = null;
  let snapshot: GhostSnapshot | null = null;
  let accepting = false;
  /** An IME composition is open: no ghost (G3). */
  let composing = false;
  let marks: SuggestionMarks | undefined;
  let acceptedKey: string | null = null;
  let disposed = false;
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = readTerminalLaunch(threadId, terminalId)?.runtimeGeneration;

  const hide = () => {
    snapshot = null;
    overlay.hide();
  };
  function guard(action: () => void): void {
    if (disposed) return;
    try {
      action();
    } catch {
      // Suggestions are cosmetic: give up on the ghost, never on the terminal.
      snapshot = null;
      try {
        overlay.hide();
      } catch {
        /* The view is being torn down. */
      }
    }
  }

  const ai = new TerminalSuggestionAi({
    threadId,
    terminalId,
    request: () => connection?.api.terminal.commandSuggestionAi,
    currentLine: () => tracker.line(screen)?.text ?? null,
    changed: () => guard(paint),
    now,
  });
  const history = new SuggestionHistorySync({
    threadId,
    terminalId,
    api: () => connection?.api.terminal,
    enabled: () => settings.terminalCommandHistorySuggestions,
    generation: () => generation,
    listed: () => guard(paintSoon),
    disposed: () => disposed,
  });
  const sourcesOn = () => settings.terminalCommandHistorySuggestions || ai.enabled;
  /**
   * The pane may show, capture and accept: a source on, foreground known, no agent. Marked panes
   * take prompt versus command from `A` and `C`, so a background child (gitstatusd, `cmd &`)
   * never turns them off; screen panes also need the foreground idle.
   */
  const active = () => {
    if (!sourcesOn() || !connection) return false;
    const foreground = readTerminalForeground(threadId, terminalId);
    if (!foreground?.known || (foreground.running && tracker.mode !== "marked")) return false;
    const agents = useTerminalStateStore.getState();
    return resolveTerminalAgentKind(agents, threadId as ThreadId, terminalId) === null;
  };
  /** The shell draws its own suggestions and the user left them to it: bigbud stands down. */
  const blockedByShell = () =>
    native.native && settings.terminalCommandSuggestionsWithShellSuggestions === "shell";
  const idle = () => {
    const foreground = readTerminalForeground(threadId, terminalId);
    return foreground?.known === true && !foreground.running;
  };

  const paint = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    const at = now();
    native.settle(screen, at);
    const shown = active() && !composing && !options.prediction?.hasPending();
    const line = shown ? tracker.line(screen) : null;
    const waiting = native.quietRequired && (!native.quietAt(at) || native.burstEndsAt() !== null);
    const open = line && !blockedByShell() && !waiting ? line.text : null;
    const fromHistory =
      open && settings.terminalCommandHistorySuggestions ? history.match(open) : null;
    const suffix = ai.resolve(open, fromHistory);
    const ghost = suffix ? fitGhost(screen, suffix) : null;
    if (!line || !ghost) return hide();
    overlay.render(ghost);
    snapshot = overlay.shown ? { ghost, lineText: line.text, alternate: screen.alternate } : null;
  };
  const paintSoon = () => {
    frame ??= requestAnimationFrame(() => guard(paint));
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!sourcesOn()) return;
    const due = [tracker.dueAt(), native.burstEndsAt()].filter((at) => at !== null);
    if (snapshot === null && native.quietRequired) due.push(native.quietEndsAt());
    // Past deadlines were already evaluated; later events (output, keys, foreground) re-check.
    const next = Math.min(...due.filter((at) => at > now()));
    if (!Number.isFinite(next)) return;
    timer = setTimeout(() => guard(tick), Math.max(0, next - now()) + 1);
  };
  const tick = () => {
    onTracker(tracker.tick(screen, now(), idle()));
    paint();
    schedule();
  };
  const onTracker = (event: TrackerEvent | null) => {
    if (event === "prompt") fetchList();
    if (event === "closed") hide();
  };

  const fetchList = () => history.fetch();

  const onMark = (mark: SuggestionMark) =>
    guard(() => {
      if (mark.kind === "prompt") native.prompt(mark.native);
      if (mark.kind === "running") {
        native.commandStarted();
        // Only a start straight after a tagged prompt carries a command (see the marks reader).
        if (mark.command && settings.terminalCommandHistorySuggestions)
          history.prepend(mark.command);
      }
      onTracker(tracker.mark(mark, now()));
      schedule();
    });

  const input = (data: string) =>
    guard(() => {
      const key = classifySuggestionKey(data);
      const at = now();
      hide();
      ai.input();
      // The first key of a line is watched too: fish and zsh draw their suggestion with its echo.
      if (key.kind === "printable" && !accepting && sourcesOn() && tracker.onPromptLine(screen))
        native.printableKey(screen, at);
      else native.otherKey();
      if (key.kind === "enter" && tracker.mode === "screen" && tracker.echoed && active()) {
        const lineText = tracker.lineText(screen);
        const command = capturedCommand(screen, lineText, native.native, tracker.lineEdits);
        if (command && settings.terminalCommandHistorySuggestions) history.record(command);
      }
      onTracker(tracker.input(key, screen, at));
      schedule();
    });

  const softReset = (bufferSwitch = false) =>
    guard(() => {
      if (bufferSwitch) tracker.bufferSwitched(now());
      else tracker.reset(now());
      ai.cancel();
      hide();
      schedule();
    });
  /** Turned back on: output went unwatched, so quiet windows start again and screen mode re-arms. */
  const resume = () => {
    native.output(now());
    if (tracker.mode === "screen") tracker.reset(now());
    schedule();
  };
  const syncGeneration = () =>
    guard(() => {
      const current = readTerminalLaunch(threadId, terminalId)?.runtimeGeneration;
      if (current === generation) return;
      generation = current;
      // A new shell: forget its markers, prompt mark and native latches.
      marks?.reset();
      tracker.reset(now(), true);
      native.forget();
      hide();
    });

  guard(() => {
    const attached = attachSuggestionMarks(terminal, onMark);
    marks = attached;
    const parsed = terminal.onWriteParsed(() =>
      guard(() => {
        // Both sources off: no per-write work (markers still reach the tracker; see `resume`).
        if (!sourcesOn()) return;
        const at = now();
        native.output(at);
        if (overlay.shown && native.lateSuggestion(screen, overlay.shown)) hide();
        onTracker(tracker.output(screen, at));
        paintSoon();
        schedule();
      }),
    );
    const rendered = terminal.onRender(() =>
      guard(() => {
        if (snapshot) paintSoon();
      }),
    );
    const scrolled = terminal.onScroll(() => guard(paintSoon));
    const resized = terminal.onResize(() => softReset());
    const buffer = terminal.buffer.onBufferChange(() => softReset(true));
    disposables.push(
      () => attached.dispose(),
      () => parsed.dispose(),
      () => rendered.dispose(),
      () => scrolled.dispose(),
      () => resized.dispose(),
      () => buffer.dispose(),
      subscribeTerminalLaunch(syncGeneration),
      watchSuggestionComposition(terminal.textarea, (next) =>
        guard(() => {
          composing = next;
          if (next) hide();
          else paintSoon();
        }),
      ),
      // Screen mode becomes ready when the poll reports the program in front has ended.
      useTerminalForegroundStore.subscribe((state, previous) => {
        const key = terminalForegroundKey(threadId, terminalId);
        if (state.byKey[key] !== previous.byKey[key]) guard(tick);
      }),
    );
  });

  return {
    input,
    interrupt: () =>
      guard(() => {
        native.otherKey();
        ai.input();
        tracker.interrupt();
        hide();
      }),
    reset: () => {
      // Reconnect, restart or a reply on the input path: no earlier prompt vouches for a start.
      guard(() => marks?.reset());
      softReset();
    },
    tryAccept(event) {
      let handled = false;
      guard(() => {
        if (event.type !== "keydown") {
          handled = acceptedKey !== null && event.key === acceptedKey;
          if (handled && event.type === "keyup") acceptedKey = null;
          return;
        }
        acceptedKey = null;
        if (!isAcceptKey(event) || !connection || !active() || composing) return;
        // Never take → or Tab from a shell that draws its own suggestions.
        if (blockedByShell()) return;
        const suffix = acceptedSuffix(snapshot, screen, tracker.lineText(screen), {
          queueIdle: connection.queueIdle(),
          predictionPending: options.prediction?.hasPending() ?? false,
        });
        if (suffix === null) return;
        event.preventDefault();
        hide();
        accepting = true;
        try {
          connection.send(suffix);
        } finally {
          accepting = false;
        }
        acceptedKey = event.key;
        handled = true;
      });
      return handled;
    },
    connect(next) {
      connection = next;
      guard(() => (tracker.promptOpen ? fetchList() : undefined));
      return () => {
        if (connection === next) connection = null;
        hide();
      };
    },
    setSettings(next) {
      const wasOn = sourcesOn();
      settings = next;
      guard(() => {
        ai.setEnabled(
          isTerminalCommandAiEnabled(next),
          `${next.textGenerationProvider ?? ""}/${next.textGenerationModel ?? ""}`,
        );
        if (!wasOn && sourcesOn()) resume();
        if (tracker.promptOpen) fetchList();
        paint();
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      ai.dispose();
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const dispose of disposables) dispose();
      overlay.dispose();
    },
  };
}
