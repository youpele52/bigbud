import * as Schema from "effect/Schema";
import { useEffect, useRef, useState, type PointerEvent } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";

export const TERMINAL_LIST_PINNED_KEY = "bigbud:terminal-list-pinned";
const REVEAL_EDGE_PX = 12;

export function useTerminalList(enabled: boolean) {
  const [pinned, setPinned] = useLocalStorage(TERMINAL_LIST_PINNED_KEY, false, Schema.Boolean);
  const [preview, setPreview] = useState(false);
  const previewRef = useRef(false);

  function updatePreview(next: boolean) {
    if (previewRef.current === next) return;
    previewRef.current = next;
    setPreview(next);
  }

  useEffect(() => {
    if (!enabled || pinned) updatePreview(false);
  }, [enabled, pinned]);

  return {
    pinned,
    preview: enabled && !pinned && preview,
    toggle() {
      updatePreview(false);
      setPinned(!pinned);
    },
    dismissPreview() {
      updatePreview(false);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      if (!enabled || pinned || event.pointerType === "touch" || event.buttons !== 0) return;
      const { currentTarget, target, clientX } = event;
      if (!(target instanceof Element) || !currentTarget.contains(target)) return;
      if (previewRef.current && target.closest("[data-terminal-list]")) return;
      if (!target.closest("[data-terminal-list-edge]")) {
        updatePreview(false);
        return;
      }
      const distanceFromRight = currentTarget.getBoundingClientRect().right - clientX;
      updatePreview(distanceFromRight >= 0 && distanceFromRight <= REVEAL_EDGE_PX);
    },
  };
}
