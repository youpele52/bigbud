import { useMemo } from "react";

import type { VoiceState } from "@bigbud/contracts/voice";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { runVoiceCommand } from "./voiceCommands";

export function VoiceLanguagePreference({ state }: { state: VoiceState }) {
  const languages = useMemo(() => {
    const options = new Set(
      state.models
        .flatMap((model) => model.languages)
        .filter(
          (language) => language.trim() && language !== "*" && language.toLowerCase() !== "auto",
        ),
    );
    if (state.preferences.language && state.preferences.language !== "*") {
      options.add(state.preferences.language);
    }
    const displayNames = new Intl.DisplayNames(undefined, { type: "language", fallback: "none" });
    return [...options]
      .filter((language) => language.toLowerCase() !== "auto")
      .map((value) => ({
        value,
        label: /^[a-z]{2,3}([_-][a-z0-9]{2,8})*$/i.test(value)
          ? (displayNames.of(value.replaceAll("_", "-")) ??
            (value === "pcm" ? "Nigerian Pidgin" : value))
          : value,
      }))
      .toSorted((left, right) => left.label.localeCompare(right.label));
  }, [state.models, state.preferences.language]);

  return (
    <Select
      value={state.preferences.language || "auto"}
      onValueChange={(language) => {
        if (language) {
          void runVoiceCommand({ type: "configure", preferences: { language } });
        }
      }}
    >
      <SelectTrigger variant="muted-outline" className="w-48" aria-label="Dictation language">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value="auto">Auto-detect</SelectItem>
        {languages.map((language) => (
          <SelectItem key={language.value} value={language.value}>
            {language.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
