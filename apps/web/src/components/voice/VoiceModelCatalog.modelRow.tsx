import { DownloadIcon, ExternalLinkIcon, HardDriveIcon, Trash2Icon } from "lucide-react";

import type { VoiceModel, VoiceState } from "@bigbud/contracts/voice";

import { Button } from "../ui/button";
import { runVoiceCommand } from "./voiceCommands";

const DETECTOR_MODEL_ID = "speech-detector";
const APPLE_SPEECH_MODEL_ID = "apple-speech";

export function formatBytes(bytes: number) {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1_000))} KB`;
  return `${(bytes / 1_000_000).toFixed(bytes >= 10_000_000 ? 0 : 1)} MB`;
}

function describeSize(model: VoiceModel) {
  return model.id === APPLE_SPEECH_MODEL_ID ? "Managed by macOS" : formatBytes(model.bytes);
}

function safeModelUrl(repository: string) {
  try {
    const url = new URL(repository);
    return url.protocol === "https:" &&
      ["huggingface.co", "www.huggingface.co"].includes(url.hostname)
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

export function VoiceModelRow({
  model,
  state,
  detector,
  recommended,
}: {
  model: VoiceModel;
  state: VoiceState;
  detector: VoiceModel | undefined;
  recommended: boolean;
}) {
  const isAppleSpeech = model.id === APPLE_SPEECH_MODEL_ID;
  const isActive = state.preferences.model === model.id;
  const download = state.download?.model === model.id ? state.download : null;
  const needsDetector = Boolean(model.installed && !detector?.installed);
  const detectorDownloading = state.download?.model === DETECTOR_MODEL_ID;
  const anotherDownload = Boolean(state.download && state.download.model !== model.id);
  const runtimeUnavailable = Boolean(model.runtimeRequired && !state.runtime?.installed);
  const canRemove = model.installed && !isActive && !model.external && !isAppleSpeech;
  const modelUrl = !isAppleSpeech ? safeModelUrl(model.repository) : null;
  const percent =
    download && download.total > 0
      ? Math.min(100, Math.round((download.received / download.total) * 100))
      : null;

  return (
    <article className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium">{model.name}</h3>
          {recommended ? <Badge tone="blue">Recommended</Badge> : null}
          {model.regional ? <Badge tone="blue">Curated regional match</Badge> : null}
          {model.compatible === false ? (
            <Badge tone="amber">Choose a supported language to use this model</Badge>
          ) : null}
          {runtimeUnavailable ? <Badge tone="amber">Voice runtime required</Badge> : null}
          {model.installed ? (
            <span className="text-xs text-green-600 dark:text-green-400">
              {isAppleSpeech
                ? "Managed by macOS"
                : model.external
                  ? "Installed · found on this computer"
                  : "Installed"}
            </span>
          ) : null}
          {isActive ? <span className="text-xs text-muted-foreground">Active</span> : null}
        </div>
        <p className="text-xs text-muted-foreground">
          {model.previewMode === "streaming"
            ? "Streaming previews"
            : model.previewMode === "windowed"
              ? "Windowed previews"
              : model.live
                ? "Supports live previews on qualified devices"
                : "Transcribes after you stop"}{" "}
          · {describeSize(model)}
          {model.minFreeRam ? ` · Requires ${formatBytes(model.minFreeRam)} free RAM` : null}
          {model.languages.length
            ? ` · ${model.languages.join(", ")}`
            : " · Automatic language detection"}
        </p>
        {model.license && model.runtimeRequired ? (
          <p className="break-words rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs font-medium text-amber-700 dark:text-amber-300">
            License and usage restrictions: {model.license}
            {model.license.includes("BY-NC")
              ? " · Non-commercial use only under this license."
              : null}
          </p>
        ) : model.license ? (
          <p className="break-words text-xs text-muted-foreground">License: {model.license}</p>
        ) : null}
        {modelUrl ? (
          <a
            href={modelUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            View model on Hugging Face <ExternalLinkIcon className="size-3" />
          </a>
        ) : null}
        {download ? <DownloadProgress download={download} percent={percent} /> : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
        {model.installed ? (
          needsDetector ? (
            <Button
              size="xs"
              variant="outline"
              disabled={detectorDownloading || anotherDownload}
              onClick={() => void runVoiceCommand({ type: "install", model: DETECTOR_MODEL_ID })}
            >
              <DownloadIcon className="size-3.5" />
              {detectorDownloading
                ? "Installing speech detection…"
                : "Install speech detection support"}
            </Button>
          ) : isActive ? (
            <Button size="xs" variant="outline" disabled>
              Active model
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              disabled={runtimeUnavailable || model.compatible === false || state.scanning}
              onClick={() =>
                void runVoiceCommand({ type: "configure", preferences: { model: model.id } })
              }
            >
              Use this model
            </Button>
          )
        ) : download ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => void runVoiceCommand({ type: "cancelDownload" })}
          >
            Cancel download
          </Button>
        ) : (
          <Button
            size="xs"
            disabled={anotherDownload || runtimeUnavailable}
            onClick={() => void runVoiceCommand({ type: "install", model: model.id })}
          >
            <DownloadIcon className="size-3.5" />
            {runtimeUnavailable
              ? "Install voice runtime first"
              : anotherDownload
                ? "Another download in progress"
                : isAppleSpeech
                  ? "Install via macOS"
                  : "Download"}
          </Button>
        )}
        {isActive && state.status === "idle" ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              if (
                window.confirm(
                  "Disable voice and deselect this model? Its files will remain on disk.",
                )
              )
                void runVoiceCommand({
                  type: "configure",
                  preferences: { enabled: false, model: null },
                });
            }}
          >
            Deselect
          </Button>
        ) : null}
        {model.external && !isActive && !isAppleSpeech ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={state.scanning || Boolean(state.download)}
            onClick={() =>
              void runVoiceCommand({ type: "storage", action: "forget", key: model.id })
            }
          >
            Forget
          </Button>
        ) : null}
        {canRemove ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Remove ${model.name}`}
            title="Remove download"
            onClick={() => {
              if (window.confirm(`Remove the downloaded model “${model.name}”?`)) {
                void runVoiceCommand({ type: "remove", model: model.id });
              }
            }}
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        ) : null}
        {!model.installed && !isAppleSpeech ? (
          <HardDriveIcon className="size-3.5 text-muted-foreground" aria-hidden />
        ) : null}
      </div>
    </article>
  );
}

export function DownloadProgress({
  download,
  percent,
}: {
  download: NonNullable<VoiceState["download"]>;
  percent: number | null;
}) {
  return (
    <div className="pt-1" role="status" aria-live="polite">
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>
          {download.component === "runtime"
            ? download.stage === "verifying"
              ? "Verifying voice runtime…"
              : "Downloading voice runtime…"
            : download.stage === "verifying"
              ? "Verifying model…"
              : "Downloading model…"}
        </span>
        <span>{percent === null ? formatBytes(download.received) : `${percent}%`}</span>
      </div>
      <progress className="mt-1 h-1.5 w-full accent-blue-500" max={100} value={percent ?? 0} />
    </div>
  );
}

export function DetectorSupportRow({
  state,
  detector,
}: {
  state: VoiceState;
  detector: VoiceModel | undefined;
}) {
  const download = state.download?.model === DETECTOR_MODEL_ID ? state.download : null;
  if (detector?.installed && !download) return null;
  const anotherDownload = Boolean(state.download && state.download.model !== DETECTOR_MODEL_ID);
  return (
    <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-medium">Speech detection support</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Install this shared component explicitly to activate an existing model that needs it. It
            is not counted as a speech model.
          </p>
        </div>
        <Button
          size="xs"
          variant="outline"
          disabled={Boolean(download) || anotherDownload}
          onClick={() => void runVoiceCommand({ type: "install", model: DETECTOR_MODEL_ID })}
        >
          <DownloadIcon className="size-3.5" />
          {download
            ? "Installing…"
            : anotherDownload
              ? "Another download in progress"
              : "Install support"}
        </Button>
      </div>
      {download ? (
        <DownloadProgress
          download={download}
          percent={download.total ? Math.round((download.received / download.total) * 100) : null}
        />
      ) : null}
    </div>
  );
}

function Badge({ children, tone }: { children: string; tone: "blue" | "amber" }) {
  const classes =
    tone === "blue"
      ? "bg-blue-500/10 text-blue-600 dark:text-blue-400"
      : "bg-amber-500/10 text-amber-600 dark:text-amber-400";
  return <span className={`rounded-full px-2 py-0.5 text-xs ${classes}`}>{children}</span>;
}
