import { useCallback, useEffect, useId, useRef } from "react";

import { useVoiceStore } from "../../../stores/voice/voice.store";

export function useComposerVoiceOwner(identity = "") {
  const localId = useId();
  const owner = `composer-${localId}${identity ? `-${encodeURIComponent(identity)}` : ""}`;
  const focusedRef = useRef(false);

  const sendFocus = useCallback((target: string | null) => {
    const voice = window.desktopBridge?.voice;
    if (!voice) return;
    void voice.command({ type: "focus", owner: target }).catch((error: unknown) => {
      useVoiceStore
        .getState()
        .setError(
          error instanceof Error ? error.message : "Could not register the focused composer.",
        );
    });
  }, []);

  const onFocusChange = useCallback(
    (focused: boolean) => {
      if (focusedRef.current === focused) return;
      focusedRef.current = focused;
      sendFocus(focused ? owner : null);
    },
    [owner, sendFocus],
  );

  useEffect(() => {
    if (focusedRef.current) sendFocus(owner);
    return () => {
      if (focusedRef.current) sendFocus(null);
    };
  }, [owner, sendFocus]);

  return { owner, onFocusChange, focusedRef };
}

export function createVoiceSessionId() {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `voice-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}
