import type { VoicePreferences, VoiceState } from "@bigbud/contracts/voice";
import { shortcutConflict, shortcutSuggestions } from "./shortcut";
import type { ResolvedKeybindingsConfig } from "@bigbud/contracts/server/keybindings.ts";

export function reportShortcutStatus(
  state: VoiceState,
  preferences: VoicePreferences | undefined,
  verified: boolean | undefined,
  rules: ResolvedKeybindingsConfig,
  publish: () => void,
) {
  state.shortcutActive = !!verified;
  state.shortcutStatus = preferences
    ? verified
      ? preferences.global
        ? "registered"
        : "local"
      : "unverified"
    : "inactive";
  const conflict = preferences && shortcutConflict(preferences.shortcut, rules);
  state.shortcutMessage = conflict
    ? `The device shortcut takes precedence over ${conflict}.`
    : preferences && !verified
      ? "Practice this shortcut to verify delivery."
      : null;
  state.shortcutSuggestions =
    conflict && preferences ? shortcutSuggestions(preferences.shortcut, rules) : [];
  publish();
}
