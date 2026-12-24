import type { ReadbackPreferences, VoicePreferences } from "@bigbud/contracts/voice";

export function configuredPreferences(
  current: VoicePreferences,
  patch: Partial<VoicePreferences>,
): VoicePreferences {
  return { ...current, ...patch };
}

export function activatedPreferences(
  current: VoicePreferences,
  patch: Partial<VoicePreferences>,
): VoicePreferences {
  return { ...current, ...patch, enabled: true, dictationEnabled: true };
}

export function readbackAfterActivation(
  current: ReadbackPreferences,
  wasEnabled: boolean,
): ReadbackPreferences {
  return wasEnabled ? current : { ...current, enabled: true, acknowledged: true };
}
