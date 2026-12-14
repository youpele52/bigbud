import type { VoiceState } from "@bigbud/contracts/voice";

import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { runVoiceCommand } from "../voice/voiceCommands";

export function VoiceTranscriptionSettings({ state }: { state: VoiceState | null }) {
  return (
    <SettingsSection title="Live transcription">
      <SettingsRow
        title="Main chat previews"
        description="Show revisable previews during recording. Preview words are not inserted into the draft."
        control={
          <Switch
            tone="success"
            checked={state?.preferences.previewMain ?? true}
            onCheckedChange={(checked) =>
              void runVoiceCommand({
                type: "configure",
                preferences: { previewMain: Boolean(checked) },
              })
            }
            aria-label="Show live previews in main chat"
          />
        }
      />
      <SettingsRow
        title="Floaty chat previews"
        description="Show revisable previews in compact chat."
        control={
          <Switch
            tone="success"
            checked={state?.preferences.previewFloaty ?? true}
            onCheckedChange={(checked) =>
              void runVoiceCommand({
                type: "configure",
                preferences: { previewFloaty: Boolean(checked) },
              })
            }
            aria-label="Show live previews in floaty chat"
          />
        }
      />
      <SettingsRow
        title="External app previews"
        description="Off by default. When enabled on a qualified target, previews appear only in the nonactivating indicator, never in the field."
        control={
          <Switch
            tone="success"
            checked={state?.preferences.previewExternal ?? false}
            onCheckedChange={(checked) =>
              void runVoiceCommand({
                type: "configure",
                preferences: { previewExternal: Boolean(checked) },
              })
            }
            aria-label="Show live previews in external apps"
          />
        }
      />
      <SettingsRow
        title="Waveform"
        description="Show microphone activity while recording."
        control={
          <Switch
            tone="success"
            checked={state?.preferences.waveform ?? true}
            onCheckedChange={(checked) =>
              void runVoiceCommand({
                type: "configure",
                preferences: { waveform: Boolean(checked) },
              })
            }
            aria-label="Show waveform while recording"
          />
        }
      />
    </SettingsSection>
  );
}
