import { useEffect } from "react";
import { useServerKeybindings } from "../rpc/serverState";

import { useVoiceStore } from "../stores/voice/voice.store";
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
