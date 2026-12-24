/**
 * Predictive typing for one xterm view. Input is only observed: nothing here alters, delays or
 * resends it, and no failure escapes into the input or output path.
 */
import type { Terminal } from "@xterm/xterm";
import { TerminalPredictionEngine, type PredictionView } from "./TerminalPrediction.engine";
import { TerminalPredictionOverlay } from "./TerminalPrediction.overlay";
import { terminalPredictionScreen } from "./TerminalPrediction.screen";

export interface TerminalPrediction {
  /** Observes input already admitted to the write queue. */
  input(data: string): void;
  /** Input that bypasses `input`, such as a deferred paste. */
  interrupt(): void;
  /** The screen or the delivery path changed: drop every guess. */
  reset(): void;
  setEnabled(enabled: boolean): void;
  /** Guesses are pending or shown (read-only; command suggestions stay hidden meanwhile). */
  hasPending(): boolean;
  dispose(): void;
}

export function attachTerminalPrediction(
  terminal: Terminal,
  now: () => number = () => performance.now(),
): TerminalPrediction {
  const screen = terminalPredictionScreen(terminal);
  const engine = new TerminalPredictionEngine(screen, now);
  const overlay = new TerminalPredictionOverlay(terminal);
  const disposables: Array<{ dispose(): void }> = [];
  let enabled = true;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;

  /** While moving back, the real cursor is left uncovered: repaint its cell as plain text. */
  const coverCursor = (view: PredictionView | null): PredictionView | null => {
    if (!view?.cursor) return view;
    const { row, cursorX: x } = screen;
    if (view.cursor.x === x || view.cells.some((cell) => cell.x === x && cell.row === row))
      return view;
    const cell = screen.cell(x, row);
    return { ...view, cells: [...view.cells, { x, row, text: cell.suggestion ? "" : cell.text }] };
  };
  const paint = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    const view = engine.view;
    if (view || overlay.visible) overlay.render(coverCursor(view));
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = undefined;
    const deadline = engine.deadline;
    if (deadline === null) return;
    timer = setTimeout(
      () =>
        guard(() => {
          engine.expire(now());
          paint();
          schedule();
        }),
      Math.max(0, deadline - now()) + 1,
    );
  };
  function guard(action: () => void): void {
    if (disposed) return;
    try {
      action();
    } catch {
      // Prediction is cosmetic: give up on the guesses, never on the terminal.
      engine.reset();
      try {
        overlay.hide();
      } catch {
        /* The view is being torn down. */
      }
    }
  }
  const update = (action: () => void) =>
    guard(() => {
      action();
      paint();
      schedule();
    });
  const reset = () => update(() => engine.reset());

  guard(() => {
    disposables.push(
      terminal.onWriteParsed(() =>
        guard(() => {
          if (!enabled) return;
          engine.output();
          schedule();
          // A confirmed guess stays until the real glyph is painted (onRender).
          if (overlay.visible || engine.view) frame ??= requestAnimationFrame(() => guard(paint));
        }),
      ),
      terminal.onRender(() => guard(paint)),
      terminal.onScroll(() => guard(paint)),
      terminal.onResize(reset),
      terminal.buffer.onBufferChange(reset),
    );
  });

  return {
    input: (data) => {
      if (enabled) update(() => engine.input(data));
    },
    interrupt: () => update(() => engine.interrupt()),
    reset,
    hasPending: () => engine.pendingCount > 0 || overlay.visible,
    setEnabled(next) {
      if (enabled === next) return;
      enabled = next;
      update(() => engine.interrupt());
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const disposable of disposables) disposable.dispose();
      overlay.dispose();
    },
  };
}
