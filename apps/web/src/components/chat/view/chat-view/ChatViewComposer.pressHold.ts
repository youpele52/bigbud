import { type RefObject, useEffect, useState } from "react";

/**
 * True while a pointer press that began on an expanded composer's page is still down. Holding the
 * composer open until release keeps the control under the pointer from moving mid-click.
 */
export function useComposerPressHold(enabled: boolean, collapsedRef: RefObject<boolean>) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let releaseTimer: number | undefined;
    const onPress = (event: PointerEvent) => {
      // Only a primary press ends in a click that needs its target to stay put.
      if (event.button !== 0) return;
      window.clearTimeout(releaseTimer);
      if (!collapsedRef.current) setHeld(true);
    };
    const onRelease = () => {
      window.clearTimeout(releaseTimer);
      // The click is dispatched right after the release; let it land first.
      releaseTimer = window.setTimeout(() => setHeld(false), 0);
    };
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("pointerup", onRelease, true);
    window.addEventListener("pointercancel", onRelease, true);
    // A native menu or a window switch can swallow the release.
    window.addEventListener("contextmenu", onRelease, true);
    // Not captured: that would also catch every element inside the page losing focus.
    window.addEventListener("blur", onRelease);
    return () => {
      window.clearTimeout(releaseTimer);
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("pointerup", onRelease, true);
      window.removeEventListener("pointercancel", onRelease, true);
      window.removeEventListener("contextmenu", onRelease, true);
      window.removeEventListener("blur", onRelease);
      setHeld(false);
    };
  }, [collapsedRef, enabled]);
  return held;
}
