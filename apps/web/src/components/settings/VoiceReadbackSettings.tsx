import { useEffect, useState } from "react";
import type { ReadbackPreferences, VoiceState } from "@bigbud/contracts/voice";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { runVoiceCommand } from "../voice/voiceCommands";

export function VoiceReadbackSettings({ state }: { state: VoiceState | null }) {
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const readback = state?.readback;
  const voices = readback?.voices ?? [];
  const selectedVoice = readback?.voice ?? "system-default";
  const busy = readback?.status !== undefined && readback.status !== "idle";
  const activeJob = readback?.job;
  const ready =
    state?.preferences.enabled &&
    !state.preferences.paused &&
    readback?.enabled &&
    readback.acknowledged &&
    !state.settingsReadOnly;
  useEffect(() => {
    if (ready && !voices.length) void runVoiceCommand({ type: "readback-scan" });
  }, [ready, voices.length]);

  const configure = (preferences: Partial<ReadbackPreferences>) =>
    void runVoiceCommand({ type: "readback-configure", preferences });

  return (
    <SettingsSection title="Read replies aloud">
      {state?.preferences.enabled && readback && !readback.acknowledged ? (
        <div className="space-y-2 border-t border-amber-500/30 bg-amber-500/5 p-4">
          <p className="text-sm font-medium">Review the new readback setting</p>
          <p className="text-xs text-muted-foreground">
            This update adds spoken replies to your existing dictation setup. Nothing will be read
            aloud until you choose. Summary uses the configured local text-generation model only.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              variant="outline"
              onClick={() => configure({ enabled: false, acknowledged: true })}
            >
              Keep dictation only
            </Button>
            <Button size="xs" onClick={() => configure({ enabled: true, acknowledged: true })}>
              Enable readback
            </Button>
          </div>
        </div>
      ) : null}
      <SettingsRow
        title="Read assistant replies"
        description="Use a local system voice for new assistant replies. This does not read past messages or require microphone access."
        control={
          <Switch
            tone="success"
            checked={Boolean(
              state?.preferences.enabled && readback?.enabled && readback.acknowledged,
            )}
            disabled={!state?.preferences.enabled || state.settingsReadOnly}
            onCheckedChange={(checked) =>
              configure({ enabled: Boolean(checked), acknowledged: true })
            }
            aria-label="Read assistant replies aloud"
          />
        }
      />
      <SettingsRow
        title="Reading mode"
        description="Full reads the reply’s prose as it arrives. Summary waits for the reply to finish and reads a short recap instead."
        control={
          <Select
            value={readback?.mode ?? "full"}
            onValueChange={(value) => {
              if (value === "full" || value === "summary") configure({ mode: value });
            }}
            disabled={!readback?.enabled}
          >
            <SelectTrigger variant="muted-outline" className="w-44" aria-label="Reading mode">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="full">Full response</SelectItem>
              <SelectItem value="summary">Summary</SelectItem>
            </SelectPopup>
          </Select>
        }
      >
        {readback?.mode === "summary" ? (
          <div className="mt-3 space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
            <p className="text-xs text-muted-foreground">
              Summary requires a verified local Ollama model configured through Codex. If it is
              unavailable, the original reply stays silent.
            </p>
            <button
              type="button"
              className="text-xs font-medium text-foreground underline-offset-4 hover:underline"
              aria-expanded={disclosureOpen}
              onClick={() => setDisclosureOpen((open) => !open)}
            >
              {disclosureOpen ? "Hide model details" : "Model and data details"}
            </button>
            {disclosureOpen ? (
              <p className="text-xs text-muted-foreground">
                Choose the model in Settings → AI → Text generation model. Only the completed
                assistant reply is sent for a local recap. No cloud fallback or additional
                confirmation.
              </p>
            ) : null}
          </div>
        ) : null}
      </SettingsRow>
      <SettingsRow
        title="Voice"
        description="Choose an installed system voice. Preview plays a fixed sample locally; no chat text is used."
        control={
          <Select
            value={selectedVoice}
            onValueChange={(value) =>
              configure({ voice: value === "system-default" ? null : value })
            }
            disabled={!readback?.enabled || voices.length === 0}
          >
            <SelectTrigger variant="muted-outline" className="w-56" aria-label="Readback voice">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="system-default">System default</SelectItem>
              {voices.map((voice) => (
                <SelectItem key={voice.id} value={voice.id}>
                  {voice.name} ({voice.language})
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      >
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={!readback?.enabled || readback.status === "speaking"}
            onClick={() => void runVoiceCommand({ type: "readback-scan" })}
          >
            Refresh voices
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!ready || busy || voices.length === 0 || state?.status !== "idle"}
            onClick={() => void runVoiceCommand({ type: "readback-preview" })}
          >
            Preview voice
          </Button>
          {busy && activeJob ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void runVoiceCommand({ type: "readback-stop", job: activeJob })}
            >
              Stop playback
            </Button>
          ) : null}
          <span className="text-xs text-muted-foreground" role="status">
            {readback?.error ??
              (voices.length
                ? `${voices.length} system voices available`
                : "No system voices found")}
          </span>
        </div>
      </SettingsRow>
      <SettingsRow
        title="Speaking rate"
        description="Adjust playback speed for the selected system voice."
        control={
          <input
            type="range"
            min="0.5"
            max="2"
            step="0.1"
            value={readback?.rate ?? 1}
            onChange={(event) => configure({ rate: Number(event.currentTarget.value) })}
            disabled={!readback?.enabled}
            aria-label="Speaking rate"
          />
        }
      />
      <SettingsRow
        title="Reading options"
        description="Full response is friendly prose by default. These optional content types are off unless you turn them on."
      >
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <ReadbackOption
            label="Include code"
            checked={readback?.includeCode ?? false}
            onChange={(checked) => configure({ includeCode: checked })}
            disabled={!readback?.enabled}
          />
          <ReadbackOption
            label="Include paths"
            checked={readback?.includePaths ?? false}
            onChange={(checked) => configure({ includePaths: checked })}
            disabled={!readback?.enabled}
          />
          <ReadbackOption
            label="Include URLs"
            checked={readback?.includeUrls ?? false}
            onChange={(checked) => configure({ includeUrls: checked })}
            disabled={!readback?.enabled}
          />
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}

function ReadbackOption({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
}) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
      {label}
      <Switch
        tone="success"
        checked={checked}
        onCheckedChange={(value) => onChange(Boolean(value))}
        disabled={disabled}
        aria-label={label}
      />
    </label>
  );
}
