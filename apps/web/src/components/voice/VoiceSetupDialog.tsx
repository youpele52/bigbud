import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { useVoiceStore } from "../../stores/voice/voice.store";
import type { VoiceState } from "@bigbud/contracts/voice";
import { isMacDesktopApp } from "../../lib/macDesktopApp";
import { openSystemPermission } from "../../lib/systemPermissions";
import { runVoiceCommand } from "./voiceCommands";
import { VoiceModelCatalog } from "./VoiceModelCatalog";
import { VoiceMicrophoneControl } from "./VoiceMicrophoneControl";
import { VoiceLanguagePreference } from "./VoiceLanguagePreference";
import { VoiceShortcutControl } from "./VoiceShortcutControl";
import {
  microphoneNeedsAccess,
  setupStepForReason,
  voiceSetupReason,
} from "./voiceReadiness.logic";

const STEPS = ["scope", "models", "microphone", "shortcut", "finish"] as const;
type SetupStep = (typeof STEPS)[number];

const STEP_COPY: Record<SetupStep, { title: string; description: string }> = {
  scope: {
    title: "Choose where to dictate",
    description:
      "Recognition runs on this computer. Dictation never submits a message or sends audio to a provider.",
  },
  models: {
    title: "Choose a speech model",
    description:
      "Check for models already on this computer, or download one you choose. Nothing downloads automatically. Speech to text models are optional for reply playback.",
  },
  microphone: {
    title: "Check your microphone",
    description:
      "Request access only when you choose. Practice recordings stay out of drafts and are never sent to a provider. Microphone access is only needed for dictation.",
  },
  shortcut: {
    title: "Choose a shortcut",
    description:
      "Choose hold-to-talk or tap-to-toggle. Shortcut checks do not use the microphone; system-wide availability depends on this computer.",
  },
  finish: {
    title: "Ready when you are",
    description:
      "Activating bigbud voice enables dictation and reading assistant replies aloud. Playback needs no microphone or speech-recognition model; dictation readiness is independent. No recording starts until you choose to dictate.",
  },
};

export function VoiceSetupDialog() {
  const open = useVoiceStore((store) => store.setupOpen);
  const error = useVoiceStore((store) => store.error);
  const closeSetup = useVoiceStore((store) => store.closeSetup);
  const available = useVoiceStore((store) => store.available);
  const state = useVoiceStore((store) => store.state);
  const [step, setStep] = useState<SetupStep>("scope");
  const requestedScan = useRef(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (!open) {
      requestedScan.current = false;
      wasOpen.current = false;
      return;
    }
    if (!wasOpen.current) {
      wasOpen.current = true;
      setStep(setupStepForReason(voiceSetupReason(state)));
    }
    if (available && !state?.scanning && !requestedScan.current) {
      requestedScan.current = true;
      void runVoiceCommand({ type: "scan" });
    }
  }, [available, open, state]);

  if (!available) return null;

  const stepIndex = STEPS.indexOf(step);
  const copy =
    step === "shortcut" && state?.shortcutHoldSupported === false
      ? {
          ...STEP_COPY[step],
          description:
            "Hold-to-talk is unavailable on Linux. Choose tap-to-toggle to use the shortcut; the microphone button remains available. The saved mode will not change until you choose Toggle.",
        }
      : STEP_COPY[step];
  const activeModel = state?.models.find((model) => model.id === state.preferences.model);
  const detectorReady = state?.models.some(
    (model) => model.id === "speech-detector" && model.installed,
  );
  const activeModelReady = Boolean(
    activeModel?.installed && activeModel.compatible !== false && detectorReady,
  );
  const stepNext = () => setStep(STEPS[Math.min(stepIndex + 1, STEPS.length - 1)] ?? "finish");
  const stepBack = () => setStep(STEPS[Math.max(stepIndex - 1, 0)] ?? "scope");

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) closeSetup();
      }}
    >
      <DialogPopup className="max-w-2xl" showCloseButton>
        <DialogHeader>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            Voice setup · Step {stepIndex + 1} of {STEPS.length}
          </p>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="max-h-[min(60vh,34rem)] overflow-y-auto">
          {step === "scope" ? <ScopeStep state={state} /> : null}
          {step === "models" ? (
            state ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-muted-foreground">
                    Choose a language first; the recommendation does not silently change your
                    selection.
                  </p>
                  <VoiceLanguagePreference state={state} />
                </div>
                <VoiceModelCatalog state={state} />
                <div className="flex gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={state.scanning}
                    onClick={() => void runVoiceCommand({ type: "scan" })}
                  >
                    Rescan
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void runVoiceCommand({ type: "chooseFolder" })}
                  >
                    Choose model folder
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground" role="status">
                Checking voice readiness…
              </p>
            )
          ) : null}
          {step === "microphone" ? (
            <div className="space-y-4">
              <VoiceMicrophoneControl status={state?.microphone} />
              {state?.preferences.global ? (
                <div className="rounded-lg border border-border/60 p-3">
                  <p className="text-sm font-medium">System-wide delivery</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {state.externalDelivery === "copy"
                      ? "System-wide dictation is copy-only on this system; no text is pasted automatically. "
                      : "Dictation may briefly use the clipboard to paste into other apps. Clipboard managers may save the text. If automatic paste is unavailable, choose Copy in the voice pill."}
                    External insertion permission is separate from microphone access.
                  </p>
                  <Button
                    size="xs"
                    variant="outline"
                    className="mt-2"
                    onClick={() =>
                      void (isMacDesktopApp()
                        ? openSystemPermission("accessibility")
                        : runVoiceCommand({ type: "accessibility" }))
                    }
                  >
                    {isMacDesktopApp() ? "Open Accessibility settings" : "Check system access"}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {step === "shortcut" ? <ShortcutStep state={state} /> : null}
          {step === "finish" ? (
            <div className="space-y-3 rounded-xl border p-4">
              <SummaryItem
                label="Model"
                value={activeModel?.name ?? "Choose an installed model in the previous step"}
              />
              <SummaryItem
                label="Scope"
                value={state?.preferences.global ? "System-wide" : "Only in bigbud"}
              />
              <SummaryItem label="Shortcut" value={state?.preferences.shortcut ?? "Not set"} />
              <p className="text-xs text-muted-foreground">
                Live preview appears only when supported by the selected model and qualified device.
                Otherwise, bigbud transcribes after you stop.
              </p>
              {!activeModelReady || !state || microphoneNeedsAccess(state.microphone) ? (
                <p className="text-xs text-muted-foreground">
                  Dictation is not ready yet. You can activate reply playback now and finish
                  dictation setup later.
                </p>
              ) : null}
            </div>
          ) : null}
        </DialogPanel>
        {error ? (
          <p role="alert" className="px-5 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter className="sm:justify-between">
          <Button size="sm" variant="ghost" onClick={closeSetup}>
            Skip for now
          </Button>
          <div className="flex gap-2">
            {stepIndex > 0 ? (
              <Button size="sm" variant="outline" onClick={stepBack}>
                Back
              </Button>
            ) : null}
            {step === "finish" ? (
              <Button
                size="sm"
                onClick={async () => {
                  const preferences = {
                    dictationEnabled: true,
                    paused: false,
                    activation: state?.preferences.activation ?? "hold",
                    activationAcknowledged: true,
                  } as const;
                  const configured = await runVoiceCommand(
                    state?.preferences.enabled
                      ? { type: "configure", preferences }
                      : { type: "activate-voice", preferences },
                  );
                  if (configured) {
                    setStep("scope");
                    closeSetup();
                  }
                }}
              >
                {state?.preferences.paused ? "Resume bigbud voice" : "Enable bigbud voice"}
              </Button>
            ) : (
              <Button size="sm" onClick={stepNext}>
                {step === "scope" ? "Continue" : "Next"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ScopeStep({ state }: { state: VoiceState | null }) {
  const global = state?.preferences.global ?? true;
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4 rounded-xl border p-4">
        <div>
          <p className="text-sm font-medium">System-wide</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Use Option/Alt+V in bigbud and other apps on this computer. External insertion may be
            copy-only on some systems.
          </p>
        </div>
        <Switch
          tone="success"
          checked={global}
          onCheckedChange={(checked) =>
            void runVoiceCommand({ type: "configure", preferences: { global: Boolean(checked) } })
          }
          aria-label="Enable system-wide voice"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Turn this off to keep dictation available only inside bigbud. You can change this later in
        Settings → Voice.
      </p>
    </div>
  );
}

function ShortcutStep({ state }: { state: VoiceState | null }) {
  return state ? <VoiceShortcutControl state={state} /> : null;
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-right text-sm">{value}</span>
    </div>
  );
}
