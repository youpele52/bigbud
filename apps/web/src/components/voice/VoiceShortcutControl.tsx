import { useEffect, useState } from "react";
import type { VoiceState } from "@bigbud/contracts/voice";
import { Button } from "../ui/button";
import { VoiceShortcutRecorder } from "./VoiceShortcutRecorder";
import { runVoiceCommand } from "./voiceCommands";

const STATUS_LABELS: Record<NonNullable<VoiceState["shortcutStatus"]>, string> = {
  inactive: "Not active",
  pending: "Waiting for your choice",
  registered: "Shortcut registered",
  local: "Only in bigbud",
  conflict: "Shortcut is already in use",
  reserved: "Shortcut is reserved by the system",
  permission: "Permission is required",
  unavailable: "Shortcut unavailable",
  unsupported: "Not supported on this system",
  unverified: "Availability not verified",
};

function displayShortcut(shortcut: string) {
  const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
  return isMac ? shortcut.replaceAll("Alt", "Option") : shortcut.replaceAll("Option", "Alt");
}

export function VoiceShortcutControl({ state }: { state: VoiceState }) {
  const [shortcutDraft, setShortcutDraft] = useState(state.preferences.shortcut);
  const [deferred, setDeferred] = useState(false);
  const readOnly = state.settingsReadOnly === true;
  const activation = state.preferences.activation ?? "hold";
  const holdUnsupported = state.shortcutHoldSupported === false;
  const status = state.shortcutStatus
    ? STATUS_LABELS[state.shortcutStatus]
    : state.shortcutActive
      ? "Shortcut registered"
      : "Not active";

  useEffect(() => setShortcutDraft(state.preferences.shortcut), [state.preferences.shortcut]);

  const chooseActivation = (mode: "hold" | "toggle") =>
    void runVoiceCommand({
      type: "configure",
      preferences: { activation: mode, activationAcknowledged: true },
    });

  return (
    <div className="space-y-3">
      {!deferred &&
      state.preferences.enabled &&
      state.preferences.activationAcknowledged !== true ? (
        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
          <p className="text-sm font-medium">Voice shortcut behavior changed</p>
          <p className="text-xs text-muted-foreground">
            {holdUnsupported
              ? "Hold-to-talk is unavailable on Linux. Choose Tap to toggle to use the shortcut; the microphone button remains available. The shortcut stays inactive until you choose; your scope and shortcut are unchanged."
              : "Hold the shortcut while dictating, or keep tap-to-toggle. The shortcut stays inactive until you choose; your scope and shortcut are unchanged."}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              disabled={readOnly || holdUnsupported}
              onClick={() => chooseActivation("hold")}
            >
              Use Hold
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={readOnly}
              onClick={() => chooseActivation("toggle")}
            >
              Keep Toggle
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setDeferred(true)}>
              Later
            </Button>
          </div>
        </div>
      ) : null}
      <fieldset className="space-y-2" disabled={readOnly || state.status !== "idle"}>
        <legend className="text-sm font-medium">Activation</legend>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant={activation === "hold" ? "default" : "outline"}
            aria-pressed={activation === "hold"}
            disabled={holdUnsupported}
            onClick={() => chooseActivation("hold")}
          >
            Hold to talk
          </Button>
          <Button
            type="button"
            size="sm"
            variant={activation === "toggle" ? "default" : "outline"}
            aria-pressed={activation === "toggle"}
            onClick={() => chooseActivation("toggle")}
          >
            Tap to toggle
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {activation === "hold"
            ? `Hold ${displayShortcut(state.preferences.shortcut)} to dictate, then release the main key to stop.`
            : `Press ${displayShortcut(state.preferences.shortcut)} once to start and again to stop.`}{" "}
          Clicking the microphone or tray control always toggles dictation.
        </p>
        {holdUnsupported ? (
          <p className="text-xs text-amber-700 dark:text-amber-400" role="status">
            Hold-to-talk is unavailable on Linux. Choose Tap to toggle to use the shortcut; Hold
            remains your saved mode until you explicitly choose Toggle. The microphone button still
            works in either mode.
          </p>
        ) : null}
      </fieldset>
      <VoiceShortcutRecorder
        value={shortcutDraft}
        currentValue={state.preferences.shortcut}
        disabled={readOnly || state.status !== "idle"}
        onChange={setShortcutDraft}
        onRecordingChange={(active) => void runVoiceCommand({ type: "shortcut-recording", active })}
        onSave={() =>
          void runVoiceCommand({
            type: "configure",
            preferences: { shortcut: shortcutDraft.trim() },
          })
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-muted-foreground" role="status" aria-live="polite">
          {status}
          {state.shortcutMessage ? ` · ${state.shortcutMessage}` : ""}
        </p>
        {state.shortcutStatus && state.shortcutStatus !== "registered" ? (
          <Button
            size="xs"
            variant="outline"
            disabled={readOnly}
            onClick={() => void runVoiceCommand({ type: "shortcut-retry" })}
          >
            Check again
          </Button>
        ) : null}
        {state.preferences.global ? (
          <Button
            size="xs"
            variant="outline"
            disabled={readOnly}
            onClick={() =>
              void runVoiceCommand({ type: "configure", preferences: { global: false } })
            }
          >
            Use in bigbud only
          </Button>
        ) : null}
      </div>
      {state.shortcutSuggestions?.length ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Suggestions are unverified until checked.</p>
          <div className="flex flex-wrap gap-2">
            {state.shortcutSuggestions.map((suggestion) => (
              <Button
                key={suggestion}
                size="xs"
                variant="outline"
                disabled={readOnly || state.status !== "idle"}
                onClick={() =>
                  void runVoiceCommand({ type: "configure", preferences: { shortcut: suggestion } })
                }
              >
                Use {suggestion}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={readOnly || state.status !== "idle"}
          onClick={() =>
            void runVoiceCommand({
              type: "shortcut-practice",
              active: state.shortcutPractice !== "waiting" && state.shortcutPractice !== "pressed",
            })
          }
        >
          {state.shortcutPractice === "waiting" || state.shortcutPractice === "pressed"
            ? "Cancel shortcut check"
            : "Practice shortcut"}
        </Button>
        <p className="text-xs text-muted-foreground" role="status" aria-live="polite">
          {state.shortcutPractice
            ? `Shortcut check: ${state.shortcutPractice}. No microphone is used.`
            : "Check that the shortcut reaches this device; no microphone is used."}
        </p>
      </div>
      {readOnly ? (
        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
          <p className="text-xs text-amber-700 dark:text-amber-400" role="status">
            Voice settings are read-only. Check voice.json for a newer version, invalid data or a
            conflicting edit. Preserve any .conflict copies before restarting.
          </p>
          <p className="text-xs text-muted-foreground">
            Export recovery saves the original voice.json bytes and a separate disabled v2 profile
            in a voice-recovery folder next to voice.json. It does not change any originals.
          </p>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void runVoiceCommand({ type: "export-recovery" })}
          >
            Export voice recovery
          </Button>
        </div>
      ) : null}
    </div>
  );
}
