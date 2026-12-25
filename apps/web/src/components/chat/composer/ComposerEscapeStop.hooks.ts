import { type RefObject, useEffect, useRef, useState } from "react";

import { closestChatScope, hasOpenChatModal, resolveKeyboardChatScope } from "~/lib/chatFocus";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { useCommandPaletteStore } from "~/stores/ui";

import {
  classifyEscapeStopKey,
  ESCAPE_STOP_HOLD_MS,
  ESCAPE_STOP_WINDOW_MS,
  isEscapeLayerOpen,
  isFocusInEscapeSurface,
  resolveEscapeStopPress,
} from "./ComposerEscapeStop.logic";

/** Whether this composer's chat scope owns the keyboard and nothing else is waiting on Escape. */
function ownsEscapePress(anchor: HTMLElement | null): boolean {
  const scope = closestChatScope(anchor);
  return (
    scope !== null &&
    scope === resolveKeyboardChatScope() &&
    !isTerminalFocused() &&
    !isFocusInEscapeSurface() &&
    !hasOpenChatModal() &&
    !useCommandPaletteStore.getState().open &&
    !isEscapeLayerOpen()
  );
}

/**
 * Pressing Escape twice calls `onStop` while `enabled`. With `holdToStop`, keeping one counted
 * press down does the same.
 *
 * The listener only observes: it never prevents or stops Escape, so single presses keep their
 * existing meaning. A press counts only if it reaches the window unconsumed. That is checked after
 * dispatch, so listener registration order cannot hide a later handler's preventDefault. Any other
 * key or pointer press between the two Escapes resets the gesture.
 */
export function useComposerEscapeStop(input: {
  readonly enabled: boolean;
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly onStop: () => void;
  readonly holdToStop?: boolean;
}): { readonly hintVisible: boolean } {
  const { anchorRef, enabled, holdToStop = false, onStop } = input;
  const onStopRef = useRef(onStop);
  const [hintVisible, setHintVisible] = useState(false);

  useEffect(() => {
    onStopRef.current = onStop;
  }, [onStop]);

  useEffect(() => {
    if (!enabled) return;
    let armedAt: number | null = null;
    let lastResetAt: number | null = null;
    let releasedAt: number | null = null;
    let hintTimer: number | undefined;
    let holdTimer: number | undefined;
    const pendingTimers = new Set<number>();
    const reachedWindow = new WeakSet<KeyboardEvent>();

    const hideHint = () => {
      window.clearTimeout(hintTimer);
      setHintVisible(false);
    };
    const disarm = () => {
      armedAt = null;
      window.clearTimeout(holdTimer);
      hideHint();
    };
    const arm = (at: number) => {
      armedAt = at;
      window.clearTimeout(hintTimer);
      // The hint lives for what is left of the window measured from the press itself. The timer
      // only hides the hint; expiry and resets are judged from event timestamps, so a busy main
      // thread delaying any timer can never change the outcome of a press.
      const remaining = at + ESCAPE_STOP_WINDOW_MS - performance.now();
      const resetSincePress = lastResetAt !== null && lastResetAt >= at;
      if (remaining <= 0 || resetSincePress) {
        setHintVisible(false);
        return;
      }
      hintTimer = window.setTimeout(hideHint, remaining);
      setHintVisible(true);
    };
    const stop = () => {
      disarm();
      onStopRef.current();
    };
    const startHold = (at: number) => {
      window.clearTimeout(holdTimer);
      if (!holdToStop || (releasedAt !== null && releasedAt >= at)) return;
      if (lastResetAt !== null && lastResetAt >= at) return;
      holdTimer = window.setTimeout(
        () => {
          // One more turn lets a release queued behind a busy main thread cancel the hold.
          holdTimer = window.setTimeout(() => {
            if (ownsEscapePress(anchorRef.current)) stop();
          }, 0);
        },
        Math.max(0, at + ESCAPE_STOP_HOLD_MS - performance.now()),
      );
    };
    // Other keys and pointer presses (e.g. clicking another thread) reset a pending first press.
    const reset = (at: number) => {
      lastResetAt = at;
      if (armedAt !== null) disarm();
    };
    const release = (at: number) => {
      releasedAt = at;
      window.clearTimeout(holdTimer);
    };

    const onKeyDownCapture = (event: KeyboardEvent) => {
      const kind = classifyEscapeStopKey(event);
      if (kind === "ignore") return;
      if (kind === "other") {
        reset(event.timeStamp);
        return;
      }
      // Snapshot before any handler runs: overlays may close themselves during dispatch.
      const owned = ownsEscapePress(anchorRef.current);
      const at = event.timeStamp;
      const timer = window.setTimeout(() => {
        pendingTimers.delete(timer);
        if (!owned || event.defaultPrevented || !reachedWindow.has(event)) {
          disarm();
          return;
        }
        if (resolveEscapeStopPress({ armedAt, lastResetAt, now: at }) === "stop") {
          stop();
          return;
        }
        arm(at);
        startHold(at);
      }, 0);
      pendingTimers.add(timer);
    };
    const onKeyDownBubble = (event: KeyboardEvent) => {
      reachedWindow.add(event);
    };
    const onPointerDownCapture = (event: PointerEvent) => {
      reset(event.timeStamp);
    };
    const onKeyUpCapture = (event: KeyboardEvent) => {
      if (event.key === "Escape") release(event.timeStamp);
    };
    // The release goes to another window once this one loses focus.
    const onBlur = (event: FocusEvent) => release(event.timeStamp);

    window.addEventListener("keydown", onKeyDownCapture, { capture: true });
    window.addEventListener("keydown", onKeyDownBubble);
    window.addEventListener("pointerdown", onPointerDownCapture, { capture: true });
    window.addEventListener("keyup", onKeyUpCapture, { capture: true });
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDownCapture, { capture: true });
      window.removeEventListener("keydown", onKeyDownBubble);
      window.removeEventListener("pointerdown", onPointerDownCapture, { capture: true });
      window.removeEventListener("keyup", onKeyUpCapture, { capture: true });
      window.removeEventListener("blur", onBlur);
      for (const timer of pendingTimers) window.clearTimeout(timer);
      window.clearTimeout(hintTimer);
      window.clearTimeout(holdTimer);
      setHintVisible(false);
    };
  }, [anchorRef, enabled, holdToStop]);

  return { hintVisible };
}
