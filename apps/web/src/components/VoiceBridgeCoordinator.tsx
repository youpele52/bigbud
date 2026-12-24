import { useEffect } from "react";
import { useServerKeybindings } from "../rpc/serverState";

import { useVoiceStore } from "../stores/voice/voice.store";
import {
  observeVoiceReadbackEvents,
  setVoiceReadbackObserver,
  stopVoiceReadback,
} from "./voice/voiceReadback";
import { toastManager } from "./ui/toast";
import { notifySummaryFallback } from "./voice/voiceReadback.notice";
import { VoiceSetupDialog } from "./voice/VoiceSetupDialog";
import { canOpenVoiceSettings, canUseLocalVoiceInRenderer } from "./voice/voiceAvailability";

let projectionRevision = 0;

/** Keeps the lightweight native voice state and setup event connected in every renderer role. */
export function VoiceBridgeCoordinator() {
  const bindings = useServerKeybindings();
  useEffect(() => {
    if (!canOpenVoiceSettings()) return;
    const project = () => {
      void window.desktopBridge?.voice
        ?.command({ type: "shortcut-context", bindings, revision: ++projectionRevision })
        .catch(() => undefined);
    };
    project();
    window.addEventListener("focus", project);
    return () => window.removeEventListener("focus", project);
  }, [bindings]);
  const applyEvent = useVoiceStore((store) => store.applyEvent);
  const setAvailable = useVoiceStore((store) => store.setAvailable);
  const setState = useVoiceStore((store) => store.setState);

  useEffect(() => {
    if (!canUseLocalVoiceInRenderer()) return;
    const unsubscribe = setVoiceReadbackObserver(observeVoiceReadbackEvents);
    const stopOnDeviceChange = () => {
      stopVoiceReadback();
      if (
        canOpenVoiceSettings() &&
        document.hasFocus() &&
        allowed(useVoiceStore.getState().state)
      ) {
        void window.desktopBridge?.voice?.command({ type: "readback-scan" }).catch(() => undefined);
      }
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", stopOnDeviceChange);
    const stopWhenUnfocused = () => {
      if (document.hidden || !document.hasFocus()) stopVoiceReadback();
    };
    window.addEventListener("blur", stopWhenUnfocused);
    document.addEventListener("visibilitychange", stopWhenUnfocused);
    const allowed = (state: ReturnType<typeof useVoiceStore.getState>["state"]) =>
      Boolean(
        state?.preferences.enabled &&
        !state.preferences.paused &&
        state.readback?.enabled &&
        state.readback.acknowledged,
      );
    const disclose = () => {
      const state = useVoiceStore.getState().state;
      if (allowed(state) && document.hasFocus() && !document.hidden)
        notifySummaryFallback(state?.readback, (notice) => toastManager.add(notice));
    };
    disclose();
    window.addEventListener("focus", disclose);
    const unsubscribeState = useVoiceStore.subscribe((store, previousStore) => {
      const state = store.state;
      const previousState = previousStore.state;
      if (
        !allowed(previousState) ||
        previousState?.readback?.mode !== state?.readback?.mode ||
        previousState?.readback?.useChatModelFallback !== state?.readback?.useChatModelFallback
      )
        disclose();
      const startedDictation = state?.status !== "idle" && previousState?.status === "idle";
      if ((allowed(previousState) && !allowed(state)) || startedDictation) stopVoiceReadback();
    });
    return () => {
      unsubscribeState();
      window.removeEventListener("focus", disclose);
      navigator.mediaDevices?.removeEventListener?.("devicechange", stopOnDeviceChange);
      window.removeEventListener("blur", stopWhenUnfocused);
      document.removeEventListener("visibilitychange", stopWhenUnfocused);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const bridge = canUseLocalVoiceInRenderer() ? window.desktopBridge?.voice : undefined;
    setAvailable(Boolean(bridge));
    if (!bridge) return;

    let active = true;
    let eventRevision = 0;
    const initialRevision = eventRevision;
    const unsubscribe = bridge.subscribe((event) => {
      eventRevision += 1;
      applyEvent(event);
    });
    void bridge
      .getState()
      .then((state) => {
        if (active && eventRevision === initialRevision) setState(state);
      })
      .catch((error: unknown) => {
        if (active) {
          useVoiceStore
            .getState()
            .setError(
              error instanceof Error ? error.message : "Could not read local voice status.",
            );
        }
      });

    return () => {
      active = false;
      unsubscribe();
      setAvailable(false);
    };
  }, [applyEvent, setAvailable, setState]);

  return canOpenVoiceSettings() ? <VoiceSetupDialog /> : null;
}
