import type { VoiceState } from "@bigbud/contracts/voice";

export type VoiceSetupReason =
  | "state-unavailable"
  | "disabled"
  | "dictation-disabled"
  | "paused"
  | "model-not-selected"
  | "model-unavailable"
  | "model-not-installed"
  | "runtime-not-installed"
  | "detector-not-installed"
  | "microphone-denied";

export function voiceSetupReason(state: VoiceState | null): VoiceSetupReason | null {
  if (!state) return "state-unavailable";
  if (!state.preferences.enabled) return "disabled";
  if (state.preferences.dictationEnabled === false) return "dictation-disabled";
  const modelId = state.preferences.model;
  if (!modelId) return "model-not-selected";
  const model = state.models.find((entry) => entry.id === modelId);
  if (model?.compatible === false) return "model-unavailable";
  if (!model || !model.installed) return "model-not-installed";
  if (model.runtimeRequired && !state.runtime?.installed) return "runtime-not-installed";
  if (!state.models.some((entry) => entry.id === "speech-detector" && entry.installed)) {
    return "detector-not-installed";
  }
  if (/denied|blocked|unavailable/i.test(state.microphone)) return "microphone-denied";
  if (state.preferences.paused) return "paused";
  return null;
}

export function setupStepForReason(reason: VoiceSetupReason | null) {
  if (
    reason === "model-not-selected" ||
    reason === "model-not-installed" ||
    reason === "runtime-not-installed" ||
    reason === "model-unavailable" ||
    reason === "detector-not-installed" ||
    reason === "state-unavailable"
  ) {
    return "models" as const;
  }
  if (reason === "microphone-denied") return "microphone" as const;
  if (reason === "paused") return "finish" as const;
  return "scope" as const;
}
