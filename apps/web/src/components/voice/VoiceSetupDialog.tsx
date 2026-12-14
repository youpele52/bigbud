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
import { runVoiceCommand } from "./voiceCommands";
import { VoiceModelCatalog } from "./VoiceModelCatalog";
import { VoicePracticeControl } from "./VoicePracticeControl";
import { VoiceLanguagePreference } from "./VoiceLanguagePreference";
import { VoiceShortcutRecorder } from "./VoiceShortcutRecorder";
import { setupStepForReason, voiceSetupReason } from "./voiceReadiness.logic";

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
      "Check for models already on this computer, or download one you choose. Nothing downloads automatically.",
  },
  microphone: {
    title: "Check your microphone",
    description:
      "Request access only when you choose. Practice recordings stay out of drafts and are never sent to a provider.",
  },
  shortcut: {
    title: "Choose a shortcut",
    description:
      "Tap once to start dictation and again to stop. The same shortcut works in bigbud and, if enabled, other apps.",
  },
  finish: {
    title: "Ready when you are",
    description:
      "Review your choice and enable voice. This does not start recording; click the composer mic when you are ready.",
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
  const copy = STEP_COPY[step];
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
              <p className="text-sm text-muted-foreground">
                Microphone status: {state?.microphone ?? "checking"}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void runVoiceCommand({ type: "permission" })}
              >
                Check microphone access
              </Button>
              <VoicePracticeControl />
              {state?.preferences.global ? (
                <div className="rounded-lg border border-border/60 p-3">
                  <p className="text-sm font-medium">System-wide delivery</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {state.externalDelivery === "copy"
                      ? "System-wide dictation is copy-only on this system; no text is pasted automatically. "
                      : "Automatic insertion is available in supported fields. Unsupported fields, including some browser editors, require explicit Copy and paste. "}
                    External insertion permission is separate from microphone access.
                  </p>
                  <Button
                    size="xs"
                    variant="outline"
                    className="mt-2"
                    onClick={() => void runVoiceCommand({ type: "accessibility" })}
                  >
                    Check system access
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
              {!activeModelReady ? (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  An installed speech model is required before voice can be enabled.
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
                disabled={!activeModelReady}
                onClick={async () => {
                  const configured = await runVoiceCommand({
                    type: "configure",
                    preferences: { enabled: true, paused: false },
                  });
                  if (configured) {
                    setStep("scope");
                    closeSetup();
                  }
                }}
              >
                {state?.preferences.paused ? "Resume bigbud voice" : "Enable bigbud voice"}
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={
                  (step === "models" && !activeModelReady) ||
                  (step === "microphone" && state?.microphone !== "granted")
                }
                onClick={stepNext}
              >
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
  const [shortcut, setShortcut] = useState(state?.preferences.shortcut ?? "");
  useEffect(() => setShortcut(state?.preferences.shortcut ?? ""), [state?.preferences.shortcut]);
  return (
    <div className="space-y-3">
      <VoiceShortcutRecorder
        value={shortcut}
        currentValue={state?.preferences.shortcut ?? ""}
        onChange={setShortcut}
        onSave={() =>
          void runVoiceCommand({ type: "configure", preferences: { shortcut: shortcut.trim() } })
        }
      />
      <p className="text-xs text-muted-foreground">
        The shortcut is checked by the desktop before it is activated. If the OS or another app owns
        it, choose a different key.
      </p>
    </div>
  );
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-right text-sm">{value}</span>
    </div>
  );
}
