import type { VoiceCommand } from "@bigbud/contracts/voice";

import { useVoiceStore } from "../../stores/voice/voice.store";

export async function runVoiceCommand(command: VoiceCommand): Promise<boolean> {
  const bridge = window.desktopBridge?.voice;
  if (!bridge) return false;
  try {
    await bridge.command(command);
    useVoiceStore.getState().setError(null);
    return true;
  } catch (error) {
    useVoiceStore
      .getState()
      .setError(
        error instanceof Error ? error.message : "The voice command could not be completed.",
      );
    return false;
  }
}
