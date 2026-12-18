import { useEffect, useRef, useState } from "react";
import { Mic2Icon, RefreshCwIcon, Settings2Icon } from "lucide-react";

import { useVoiceStore } from "../../stores/voice/voice.store";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { VoiceModelCatalog } from "../voice/VoiceModelCatalog";
import { VoiceCleanupSettings } from "../voice/VoiceCleanupSettings";
import { VoiceMicrophoneControl } from "../voice/VoiceMicrophoneControl";
import { runVoiceCommand } from "../voice/voiceCommands";
import { VoiceLanguagePreference } from "../voice/VoiceLanguagePreference";
import { VoiceShortcutControl } from "../voice/VoiceShortcutControl";
import { VoiceReadbackSettings } from "./VoiceReadbackSettings";
import { VoiceTranscriptionSettings } from "./VoiceTranscriptionSettings";

export function VoiceSettingsPanel() {
  const available = useVoiceStore((store) => store.available);
  const state = useVoiceStore((store) => store.state);
  const error = useVoiceStore((store) => store.error);
  const openSetup = useVoiceStore((store) => store.openSetup);
  const requestedScan = useRef(false);
  const [exported, setExported] = useState(false);

  useEffect(() => {
    if (!available || requestedScan.current) return;
    requestedScan.current = true;
    void runVoiceCommand({ type: "scan" });
  }, [available]);

  if (!available) {
    return (
      <SettingsPageContainer>
        <SettingsSection title="bigbud voice" icon={<Mic2Icon className="size-3" />}>
          <SettingsRow description="Local dictation settings are available in the bigbud desktop app." />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer>
      <SettingsSection title="bigbud voice" icon={<Mic2Icon className="size-3" />}>
        <SettingsRow
          title="Activate bigbud voice"
          description="Turns on both dictation and reading assistant replies aloud. No recording starts and nothing downloads automatically."
          control={
            <Switch
              tone="success"
              checked={state?.preferences.enabled ?? false}
              onCheckedChange={(checked) =>
                void runVoiceCommand(
                  checked
                    ? { type: "activate-voice", preferences: {} }
                    : { type: "configure", preferences: { enabled: false } },
                )
              }
              aria-label="Activate bigbud voice"
            />
          }
        />
        <SettingsRow
          title="Dictation"
          description="Speech recognition runs on this computer. Dictation inserts text into the draft and never sends it."
          control={
            <Switch
              tone="success"
              checked={Boolean(
                state?.preferences.enabled && state.preferences.dictationEnabled !== false,
              )}
              disabled={!state?.preferences.enabled || state.settingsReadOnly}
              onCheckedChange={(checked) =>
                void runVoiceCommand({
                  type: "configure",
                  preferences: { dictationEnabled: Boolean(checked) },
                })
              }
              aria-label="Enable dictation"
            />
          }
        />
        <SettingsRow
          title="Availability"
          description="Choose where the shortcut works. In other apps, dictation may briefly use the clipboard. Clipboard managers may save the text."
          control={
            <Select
              value={state?.preferences.global ? "system" : "in-app"}
              onValueChange={(value) => {
                if (value === "system" || value === "in-app") {
                  void runVoiceCommand({
                    type: "configure",
                    preferences: { global: value === "system" },
                  });
                }
              }}
              disabled={!state?.preferences.enabled}
            >
              <SelectTrigger
                variant="muted-outline"
                className="w-44"
                aria-label="Voice availability"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="system">System-wide</SelectItem>
                <SelectItem value="in-app">Only in bigbud</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        {state ? (
          <SettingsRow
            title="Dictation language"
            description="Choose a recognition language or let a compatible model detect it. Language changes do not switch models."
            control={<VoiceLanguagePreference state={state} />}
          />
        ) : null}
        <SettingsRow
          title={state?.preferences.paused ? "Voice is paused" : "Voice is active"}
          description={
            state?.preferences.paused
              ? "Resume to use the mic or global shortcut."
              : "Pause releases the global shortcut and stops dictation."
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={!state?.preferences.enabled}
              onClick={() =>
                void runVoiceCommand({
                  type: "configure",
                  preferences: { paused: !state?.preferences.paused },
                })
              }
            >
              {state?.preferences.paused ? "Resume" : "Pause"}
            </Button>
          }
        />
        <SettingsRow
          title="Setup walkthrough"
          description="Review model discovery, microphone access, the practice recording, and shortcut scope."
          control={
            <Button size="sm" variant="outline" onClick={openSetup}>
              Open setup
            </Button>
          }
        />
        {state?.externalDelivery === "copy" ? (
          <p className="mx-4 mb-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-muted-foreground sm:mx-5">
            This system cannot currently confirm safe text insertion into other apps. External
            dictation is copy-only; no text is pasted automatically.
          </p>
        ) : null}
      </SettingsSection>

      <VoiceReadbackSettings state={state} />

      <SettingsSection title="Microphone & shortcut" icon={<Settings2Icon className="size-3" />}>
        <SettingsRow
          title="Microphone permission"
          description="Only needed for dictation, not for reading replies aloud."
        >
          <div className="mt-3">
            <VoiceMicrophoneControl status={state?.microphone} />
          </div>
        </SettingsRow>
        <SettingsRow
          title="Microphone device"
          description="Choose an available input, or use the system default."
          control={
            <Select
              value={state?.preferences.device ?? "system-default"}
              onValueChange={(value) =>
                void runVoiceCommand({
                  type: "configure",
                  preferences: { device: value === "system-default" ? null : value },
                })
              }
            >
              <SelectTrigger
                variant="muted-outline"
                className="w-56"
                aria-label="Microphone device"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="system-default">System default</SelectItem>
                {(state?.devices ?? []).map((device) => (
                  <SelectItem key={device} value={device}>
                    {device}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        >
          <div className="mt-3">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void runVoiceCommand({ type: "devices" })}
            >
              <RefreshCwIcon className="size-3.5" /> Refresh devices
            </Button>
          </div>
        </SettingsRow>
        <SettingsRow
          title="Shortcut and activation"
          description="Choose hold-to-talk or tap-to-toggle, record a device-local shortcut, and recover from conflicts. Shortcut checks do not use the microphone."
        >
          {state ? <VoiceShortcutControl state={state} /> : null}
          <SettingsRow
            title="Older desktop versions"
            description={
              exported
                ? "Saved voice.json.v1-disabled beside voice.json. Current settings are unchanged."
                : "Save a separate copy of these settings with voice disabled for an older app."
            }
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={exported || state?.status !== "idle" || state.settingsReadOnly}
                onClick={async () =>
                  setExported(await runVoiceCommand({ type: "export-disabled-v1" }))
                }
              >
                Export disabled copy
              </Button>
            }
          />
          {state?.preferences.global ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2">
              <p className="text-xs text-muted-foreground">
                System-wide mode may need OS shortcut permission.
              </p>
              <Button
                size="xs"
                variant="outline"
                disabled={state.settingsReadOnly === true}
                onClick={() => void runVoiceCommand({ type: "accessibility" })}
              >
                Check system access
              </Button>
            </div>
          ) : null}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Speech models">
        <SettingsRow
          title="Preload speech model"
          description="Prepare the selected local model for faster dictation at launch and when you enable dictation or switch models. This uses extra memory but leaves the microphone off."
          control={
            <Switch
              tone="success"
              checked={state?.preferences.preloadModel ?? false}
              disabled={state?.status !== "idle" || state.settingsReadOnly}
              onCheckedChange={(preloadModel) =>
                void runVoiceCommand({ type: "configure", preferences: { preloadModel } })
              }
              aria-label="Preload speech model"
            />
          }
        />
        <SettingsRow
          title="Installed and available models"
          description="Choose a compatible model on this computer or download one. Apple Speech is managed by macOS. Speech detection is shared across models."
          status={
            state
              ? `${state.models.filter((model) => model.id !== "speech-detector" && model.installed).length} installed`
              : undefined
          }
          statusPlacement="below"
        >
          <div className="mt-3 flex gap-2">
            <Button
              size="xs"
              variant="outline"
              onClick={() => void runVoiceCommand({ type: "scan" })}
              disabled={state?.scanning}
            >
              <RefreshCwIcon className="size-3.5" /> {state?.scanning ? "Scanning…" : "Rescan"}
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void runVoiceCommand({ type: "chooseFolder" })}
            >
              Choose model folder
            </Button>
          </div>
          {state ? (
            <div className="mt-4">
              <VoiceModelCatalog state={state} />
            </div>
          ) : null}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Text cleanup">
        <SettingsRow
          title="Clean up after dictation"
          description="Remove only clear filler words and accidental phrase restarts. Off is verbatim; on-device cleanup remains offline."
          control={
            <Switch
              tone="success"
              checked={state?.preferences.cleanup !== "off"}
              onCheckedChange={(checked) =>
                void runVoiceCommand({
                  type: "configure",
                  preferences: { cleanup: checked ? "local" : "off" },
                })
              }
              aria-label="Clean up after dictation"
            />
          }
        />
        <VoiceCleanupSettings />
        <SettingsRow
          title="English cleanup preview"
          description="Only explicit English dictation uses these rules. Auto-detect and other languages stay verbatim."
        >
          <p className="rounded-lg border bg-muted/40 p-3 text-sm">
            {state?.preferences.cleanup === "local"
              ? "Please open the settings."
              : "Please open, hmm, please open the settings."}
          </p>
        </SettingsRow>
      </SettingsSection>

      <VoiceTranscriptionSettings state={state} />

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Voice controls are device-local. Dictation is never sent automatically. To use the composer
        mic, return to a chat and click the existing microphone button.
      </p>
    </SettingsPageContainer>
  );
}
