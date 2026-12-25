import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import type { ReadbackPreferences, VoiceState } from "@bigbud/contracts/voice";

import { DEFAULT_READBACK_MODE, VOICE_PREVIEW_SENTENCE } from "@bigbud/shared/voiceReadback";
import { SpeakingRateSlider } from "../voice/SpeakingRate";
import { hasFixedRate } from "../voice/speakingRate.logic";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { VoicePackSettings } from "./VoicePackSettings";
import { runVoiceCommand } from "../voice/voiceCommands";

export function VoiceReadbackSettings({ state }: { state: VoiceState | null }) {
  const readback = state?.readback;
  const voices = readback?.voices ?? [];
  const selectedVoice = readback?.voice ?? "system-default";
  const busy = readback?.status !== undefined && readback.status !== "idle";
  const activeJob = readback?.job;
  const fixedRate = hasFixedRate(readback);
  const missingVoice = Boolean(readback?.voice && !voices.some(({ id }) => id === readback.voice));
  const defaultVoice = voices.find(({ id }) => id === readback?.defaultVoiceId);
  const voiceOptions = [
    {
      value: "system-default",
      label: defaultVoice
        ? `System default · ${defaultVoice.name} (${defaultVoice.language})`
        : "System default",
    },
    ...voices.map(({ id, name, language }) => ({ value: id, label: `${name} (${language})` })),
  ];
  const inventory = missingVoice
    ? "Selected voice unavailable. Refresh voices or choose another voice."
    : (readback?.error ??
      (voices.length === 1
        ? "1 local voice available"
        : voices.length
          ? `${voices.length} local voices available`
          : "No local voices found"));
  const status = {
    summarizing: "Generating summary…",
    paused: "Playback paused",
    speaking: "Reading aloud",
    idle: inventory,
  }[readback?.status ?? "idle"];
  const ready =
    state?.preferences.enabled &&
    !state.preferences.paused &&
    readback?.enabled &&
    readback.acknowledged &&
    !state.settingsReadOnly;
  const hasSystemVoices = voices.some((v) => !v.id.startsWith("neural:"));
  useEffect(() => {
    if (ready && !hasSystemVoices) void runVoiceCommand({ type: "readback-scan" });
  }, [ready, hasSystemVoices]);

  const configure = (preferences: Partial<ReadbackPreferences>) =>
    void runVoiceCommand({ type: "readback-configure", preferences });

  return (
    <>
      <SettingsSection title="Read aloud">
        {state?.preferences.enabled && readback && !readback.acknowledged ? (
          <div className="space-y-2 border-t border-amber-500/30 bg-amber-500/5 p-4">
            <p className="text-sm font-medium">Review the new readback setting</p>
            <p className="text-xs text-muted-foreground">
              This update adds spoken replies to your existing dictation setup. Nothing will be read
              aloud until you choose.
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
          description="Use a local voice for new assistant replies. This does not read past messages or require microphone access."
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
          description="Summary is the default. It reads replies of 50 words or fewer directly and summarizes longer replies after they finish. Full reads the reply’s prose as it arrives."
          control={
            <Select
              value={readback?.mode ?? DEFAULT_READBACK_MODE}
              onValueChange={(value) => {
                if (value === "full" || value === "summary") configure({ mode: value });
              }}
              disabled={!readback?.enabled}
            >
              <SelectTrigger variant="muted-outline" className="w-44" aria-label="Reading mode">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="summary">Summary</SelectItem>
                <SelectItem value="full">Full response</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        {readback && (readback.mode ?? DEFAULT_READBACK_MODE) === "summary" ? (
          <SettingsRow
            title="Use chat model as fallback"
            description="If local summarization is unavailable, bigbud can send just the completed reply to the original chat provider. This may count toward usage limits or incur charges. Supports verified CLIProxy, local Ollama and direct Codex or Claude API-key connections, not subscription-only sessions."
            control={
              <Switch
                tone="success"
                checked={readback.useChatModelFallback ?? true}
                disabled={state?.settingsReadOnly}
                onCheckedChange={(checked) => configure({ useChatModelFallback: Boolean(checked) })}
                aria-label="Use chat model as fallback"
              />
            }
          >
            <Link
              to="/settings/ai"
              hash="text-generation-model"
              className="text-xs underline underline-offset-4"
            >
              Text generation settings
            </Link>
          </SettingsRow>
        ) : null}
      </SettingsSection>
      <VoicePackSettings state={state} />
      <SettingsSection title="Voice &amp; playback">
        <SettingsRow
          title="Voice"
          description="Choose an installed voice. Preview plays a fixed sample locally; no chat text is used."
          control={
            <Select
              items={voiceOptions}
              value={selectedVoice}
              onValueChange={(value) =>
                configure({ voice: value === "system-default" ? null : value })
              }
              disabled={
                !readback?.enabled ||
                (!missingVoice && voices.length === 0) ||
                state?.settingsReadOnly
              }
            >
              <SelectTrigger variant="muted-outline" className="w-56" aria-label="Readback voice">
                <SelectValue>{missingVoice ? "Voice unavailable" : undefined}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {voiceOptions.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    {label}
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
              disabled={!readback?.enabled || busy || state?.settingsReadOnly}
              onClick={() => void runVoiceCommand({ type: "readback-scan" })}
            >
              Refresh voices
            </Button>
            <span className="text-xs text-muted-foreground" role="status">
              {status}
            </span>
          </div>
        </SettingsRow>
        <SettingsRow
          title="Speaking rate"
          description={
            fixedRate
              ? "Pocket TTS reads at its own speed. Your saved rate applies to other voices."
              : "Adjust how fast the selected voice reads. Changes apply from the next phrase."
          }
          status={
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <p className="text-xs text-muted-foreground">“{VOICE_PREVIEW_SENTENCE}”</p>
              <Button
                size="xs"
                variant="outline"
                disabled={
                  !ready || busy || missingVoice || voices.length === 0 || state?.status !== "idle"
                }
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
            </div>
          }
          control={
            // Balance the multiplier above the track without shifting the composer popover.
            <div className="w-56 max-w-full sm:pb-5">
              <SpeakingRateSlider rate={readback?.rate ?? 1} disabled={!ready || fixedRate} />
            </div>
          }
        />
      </SettingsSection>
      <SettingsSection title="Reading options">
        <SettingsRow
          title="What to read"
          searchTerms={["inline code", "code blocks", "paths", "URLs"]}
          description="Inline code includes short commands, version numbers and names within a sentence. Code blocks are separate."
        >
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <ReadbackOption
              label="Include inline code"
              checked={readback?.includeInlineCode ?? true}
              onChange={(checked) => configure({ includeInlineCode: checked })}
              disabled={!readback?.enabled}
            />
            <ReadbackOption
              label="Include code blocks"
              checked={readback?.includeCode ?? false}
              onChange={(checked) => configure({ includeCode: checked })}
              disabled={!readback?.enabled}
            />
            <ReadbackOption
              label="Include paths"
              checked={readback?.includePaths ?? true}
              onChange={(checked) => configure({ includePaths: checked })}
              disabled={!readback?.enabled}
            />
            <ReadbackOption
              label="Include URLs"
              checked={readback?.includeUrls ?? true}
              onChange={(checked) => configure({ includeUrls: checked })}
              disabled={!readback?.enabled}
            />
          </div>
        </SettingsRow>
      </SettingsSection>
    </>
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
