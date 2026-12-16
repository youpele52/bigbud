import type { VoiceModel, VoiceState } from "@bigbud/contracts/voice";

import { Switch } from "../ui/switch";
import { runVoiceCommand } from "./voiceCommands";
import { DetectorSupportRow, VoiceModelRow, formatBytes } from "./VoiceModelCatalog.modelRow";
import { VoiceRuntimeRow } from "./VoiceRuntimeRow";
import { VoiceStorage } from "./VoiceStorage";

const DETECTOR_MODEL_ID = "speech-detector";
const APPLE_SPEECH_MODEL_ID = "apple-speech";

export function VoiceModelCatalog({ state }: { state: VoiceState }) {
  const models = state.models.filter((model) => model.id !== DETECTOR_MODEL_ID);
  const downloadableModels = models.filter((model) => model.id !== APPLE_SPEECH_MODEL_ID);
  const appleSpeech = models.find((model) => model.id === APPLE_SPEECH_MODEL_ID);
  const detector = state.models.find((model) => model.id === DETECTOR_MODEL_ID);
  const recommended = models.find((model) => model.id === state.recommended);
  const measured = !!recommended && state.measuredRecommendation === recommended.id;
  const remaining = (model: VoiceModel | undefined) => {
    if (!model || model.installed) return 0;
    const partial = state.storage?.partials[model.id] ?? 0;
    return partial > model.bytes ? model.bytes : model.bytes - partial;
  };
  const runtimeRemaining =
    recommended?.runtimeRequired && state.runtime && !state.runtime.installed
      ? Math.max(0, state.runtime.bytes - (state.storage?.partials["voice-runtime"] ?? 0))
      : 0;
  const bytes = remaining(recommended) + remaining(detector);
  const downloadCount = downloadableModels.length;

  return (
    <div className="space-y-4">
      <label className="flex items-center justify-between gap-3 text-sm">
        Prefer live previews when available
        <Switch
          aria-label="Prefer live previews when available"
          checked={!!state.preferences.preferLive}
          disabled={state.scanning || state.status !== "idle"}
          onCheckedChange={(preferLive) =>
            void runVoiceCommand({ type: "configure", preferences: { preferLive } })
          }
        />
      </label>
      {state.preferences.preferLive && !measured ? (
        <p className="text-xs text-muted-foreground">
          Live performance hasn’t been measured for this device. You can still try a streaming
          model.
        </p>
      ) : null}
      {recommended ? (
        <section
          className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-4"
          aria-label={measured ? "Recommended speech model" : "Compatible speech model"}
        >
          <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
            {recommended.installed
              ? "Found on this computer"
              : recommended.regional
                ? "Curated regional match for your language"
                : measured
                  ? "Measured recommendation for your device"
                  : "Matches your language"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {recommended.previewMode === "streaming"
              ? "Supports streaming previews when this device is qualified."
              : recommended.previewMode === "windowed"
                ? "Supports windowed previews while recording."
                : recommended.live
                  ? "Supports live previews when this device is qualified."
                  : "Transcribes after you stop recording."}{" "}
            {recommended.runtimeRequired && !state.runtime
              ? "Voice runtime is not currently available."
              : recommended.installed &&
                  detector?.installed &&
                  (!recommended.runtimeRequired || state.runtime?.installed)
                ? "No download required."
                : recommended.id === APPLE_SPEECH_MODEL_ID
                  ? "Managed by macOS."
                  : bytes
                    ? `${formatBytes(bytes)} remaining${
                        !detector?.installed ? " including speech detection" : ""
                      }.`
                    : "Ready to verify."}{" "}
            {recommended.runtimeRequired && state.runtime && !state.runtime.installed
              ? `Voice runtime is not installed${
                  runtimeRemaining > 0 ? ` (${formatBytes(runtimeRemaining)} separately)` : ""
                }.`
              : null}
            {state.storage ? ` ${formatBytes(state.storage.freeBytes)} free.` : null}
          </p>
          <VoiceModelRow
            model={recommended}
            state={state}
            detector={detector}
            recommended={measured}
          />
        </section>
      ) : null}

      <p className="text-xs text-muted-foreground">
        {downloadCount} speech model downloads
        {models.some((model) => model.id === APPLE_SPEECH_MODEL_ID)
          ? " plus Apple Speech managed by macOS"
          : ""}
        .{" "}
        {state.runtime
          ? "Speech detection and the optional voice runtime are separate downloads."
          : "Speech detection is a separate download."}
      </p>

      {models.length === 0 ? (
        <p
          className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground"
          role="status"
        >
          {state.scanning
            ? "Checking for compatible speech models…"
            : "No speech models were found. Rescan to check this computer."}
        </p>
      ) : null}
      {downloadableModels.length > 0 ? (
        <details
          className="divide-y rounded-xl border"
          open={!recommended || Boolean(state.download && state.download.model !== recommended.id)}
        >
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
            Browse all {downloadCount} speech models
          </summary>
          {downloadableModels
            .filter((model) => model.id !== recommended?.id)
            .map((model) => (
              <VoiceModelRow
                key={model.id}
                model={model}
                state={state}
                detector={detector}
                recommended={false}
              />
            ))}
        </details>
      ) : null}
      {appleSpeech && appleSpeech.id !== recommended?.id ? (
        <section className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            Apple Speech · managed by macOS
          </p>
          <VoiceModelRow
            model={appleSpeech}
            state={state}
            detector={detector}
            recommended={false}
          />
        </section>
      ) : null}

      <VoiceRuntimeRow state={state} />
      <DetectorSupportRow state={state} detector={detector} />
      <VoiceStorage state={state} />
    </div>
  );
}
