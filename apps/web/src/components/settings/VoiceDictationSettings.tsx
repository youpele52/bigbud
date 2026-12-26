import type { VoiceState } from "@bigbud/contracts/voice";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { isMacDesktopApp } from "../../lib/macDesktopApp";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { VoiceModelCatalog } from "../voice/VoiceModelCatalog";
import { VoiceCleanupSettings } from "../voice/VoiceCleanupSettings";
import { VoiceMicrophoneControl } from "../voice/VoiceMicrophoneControl";
import { runVoiceCommand } from "../voice/voiceCommands";
import { VoiceLanguagePreference } from "../voice/VoiceLanguagePreference";
import { VoiceShortcutControl } from "../voice/VoiceShortcutControl";
import { MacPermissionsSummary } from "./MacPermissionsSettingsSection";
import { VoicePasteAccessNotice } from "./VoicePasteAccessNotice";
import { VoiceTranscriptionSettings } from "./VoiceTranscriptionSettings";
export function VoiceDictationSettings({ state }: { state: VoiceState | null }) {
  return (
    <>
      <SettingsSection title="Dictation">
        <SettingsRow
          title="Enable dictation"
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
        {state?.externalDelivery === "copy" ? <VoicePasteAccessNotice /> : null}
      </SettingsSection>
      <SettingsSection title="Microphone & shortcut">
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
          {state?.preferences.global ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2">
              {isMacDesktopApp() ? (
                <p className="text-xs text-muted-foreground">
                  Pasting into other apps needs Accessibility.{" "}
                  <MacPermissionsSummary permissions={["accessibility"]} />
                </p>
              ) : (
                <>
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
                </>
              )}
            </div>
          ) : null}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Speech to text models">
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
          searchTerms={["speech models", ...(state?.models.map((model) => model.name) ?? [])]}
          description={`Choose a compatible model on this computer or download one.${isMacDesktopApp() ? " Apple Speech is managed by macOS." : ""} Speech detection is shared across models.`}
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
      <VoiceTranscriptionSettings state={state} />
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
      <p className="text-xs text-muted-foreground">
        Voice controls are device-local. Dictation is never sent automatically. To use the composer
        mic, return to a chat and click the existing microphone button.
      </p>
    </>
  );
}
