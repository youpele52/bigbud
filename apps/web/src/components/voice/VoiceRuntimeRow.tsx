import { DownloadIcon, Trash2Icon } from "lucide-react";

import type { VoiceState } from "@bigbud/contracts/voice";

import { Button } from "../ui/button";
import { runVoiceCommand } from "./voiceCommands";
import { DownloadProgress, formatBytes } from "./VoiceModelCatalog.modelRow";

export function VoiceRuntimeRow({ state }: { state: VoiceState }) {
  const runtime = state.runtime;
  if (!runtime) return null;

  const download = state.download?.model === "voice-runtime" ? state.download : null;
  const selectedPackage = state.models.some(
    (model) => model.id === state.preferences.model && model.runtimeRequired,
  );
  const anotherDownload = Boolean(state.download && !download);
  const canRemove =
    runtime.installed &&
    !selectedPackage &&
    state.status === "idle" &&
    !state.scanning &&
    !state.download;
  const partial = state.storage?.partials["voice-runtime"] ?? 0;
  const percent =
    download && download.total > 0
      ? Math.min(100, Math.round((download.received / download.total) * 100))
      : null;

  return (
    <section className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">Voice processing runtime</p>
          <p className="text-xs text-muted-foreground">
            {runtime.installed
              ? `Installed · version ${runtime.version}`
              : `Required by some speech models · ${formatBytes(runtime.bytes)}`}
          </p>
          {!runtime.installed && !download ? (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Install this runtime separately before downloading or using packages that require it.
            </p>
          ) : null}
          {selectedPackage && runtime.installed ? (
            <p className="text-xs text-muted-foreground">
              Keep the runtime installed while the selected speech model uses it.
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {download ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void runVoiceCommand({ type: "cancelDownload" })}
            >
              Cancel runtime download
            </Button>
          ) : runtime.installed ? (
            canRemove ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Remove voice runtime"
                title="Remove voice runtime"
                onClick={() => {
                  if (window.confirm("Remove the installed voice runtime?")) {
                    void runVoiceCommand({ type: "remove-runtime" });
                  }
                }}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            ) : null
          ) : (
            <Button
              size="xs"
              disabled={anotherDownload || state.status !== "idle" || state.scanning}
              onClick={() => void runVoiceCommand({ type: "install-runtime" })}
            >
              <DownloadIcon className="size-3.5" />
              {anotherDownload
                ? "Another download in progress"
                : partial > 0
                  ? "Repair voice runtime"
                  : "Download voice runtime"}
            </Button>
          )}
        </div>
      </div>
      {download ? <DownloadProgress download={download} percent={percent} /> : null}
    </section>
  );
}
