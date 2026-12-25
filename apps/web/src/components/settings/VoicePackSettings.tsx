import {
  VoiceModelCard,
  ModelBadge,
  ModelBrowser,
  ModelInstallStatus,
  ModelSource,
} from "../voice/VoiceModelCard";
import { ArrowUpRightIcon, DownloadIcon, HardDriveIcon, Trash2Icon } from "lucide-react";
import { useSettingsSearch } from "./SettingsSearch.context";
import type { VoiceState, VoicePack, VoicePackId } from "@bigbud/contracts/voice";
import { formatBytes } from "@bigbud/shared/bytes";

import { Button } from "../ui/button";
import { runVoiceCommand } from "../voice/voiceCommands";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const sources: Record<VoicePackId, string> = {
  kokoro: "csukuangfj/kokoro-int8-multi-lang-v1_0",
  kitten: "csukuangfj2/kitten-nano-en-v0_8-int8",
  "kitten-micro": "csukuangfj2/kitten-micro-en-v0_8",
  "kitten-mini": "csukuangfj2/kitten-mini-en-v0_8",
  "kokoro-full": "csukuangfj/kokoro-multi-lang-v1_0",
  pocket: "csukuangfj2/sherpa-onnx-pocket-tts-int8-2026-01-26",
};
export function VoicePackSettings({ state }: { state: VoiceState | null }) {
  const { query } = useSettingsSearch();
  const readback = state?.readback;
  if (readback?.packsUnsupported) {
    return (
      <SettingsSection title="Text to speech models">
        <SettingsRow
          title="Installed and available models"
          description="Text to speech models aren’t available on this platform yet. bigbud reads replies with the system voices under Voice &amp; playback below."
          searchTerms={["neural voice packs", "text to speech models"]}
        />
      </SettingsSection>
    );
  }
  if (!state || !readback?.packs || (!readback.packs.length && !readback.packError)) return null;
  const download = readback.packDownload;
  const busy = state.settingsReadOnly || Boolean(download) || readback.status !== "idle";

  const featured =
    readback.packs.find((pack) => readback.voice?.startsWith(`neural:${pack.id}:`)) ??
    readback.packs.find((pack) => pack.recommended) ??
    readback.packs[0];
  const others = readback.packs.filter((pack) => pack !== featured);
  const systemVoices = readback.voices.filter((voice) => !voice.id.startsWith("neural:")).length;
  const renderPack = (pack: VoicePack) => {
    const selected = readback.voice?.startsWith(`neural:${pack.id}:`);
    const installed = pack.installed && !pack.damaged;
    const removable =
      !pack.external && (installed || pack.runtimeOnly || pack.damaged || pack.partial);
    const active = download?.id === pack.id ? download : null;
    return (
      <VoiceModelCard key={pack.id} highlight={pack === featured}>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{pack.name}</h3>
            {pack.recommended ? <ModelBadge tone="blue">Recommended</ModelBadge> : null}
            {installed ? (
              <ModelInstallStatus active={Boolean(selected)} external={Boolean(pack.external)} />
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {pack.bytes > 0 ? `${formatBytes(pack.bytes)} · ` : null}
            {pack.speakers} {pack.speakers === 1 ? "speaker" : "speakers"} · en
            {pack.external && !installed ? " · Local folder (read-only)" : ""}
            {pack.runtimeOnly ? " · Model verified" : null}
          </p>
          <p className="text-xs text-muted-foreground">License: {pack.license}</p>
          {pack.credit ? (
            <p className="text-xs text-muted-foreground">
              {pack.credit}{" "}
              <a
                href="https://github.com/kyutai-labs/pocket-tts"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 underline-offset-4 hover:text-foreground hover:underline"
              >
                <ArrowUpRightIcon className="size-3" aria-hidden="true" />
                Kyutai’s terms of use
              </a>
            </p>
          ) : null}
          <ModelSource url={`https://huggingface.co/${sources[pack.id]}`} />
          {!active && (pack.damaged || (pack.partial && !installed)) ? (
            <p className="text-xs text-amber-600 dark:text-amber-400">
              {pack.damaged
                ? "Damaged pack. Remove it before downloading again."
                : "Incomplete download. Download to resume or remove the saved files."}
            </p>
          ) : null}
          {active ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <progress
                aria-label={`Downloading ${pack.name}`}
                className="h-1.5 w-24 accent-blue-500"
                value={active.total > 0 ? active.received : undefined}
                max={active.total > 0 ? active.total : undefined}
              />
              {formatBytes(active.received)}
              {active.total > 0 ? ` of ${formatBytes(active.total)}` : ""}
            </div>
          ) : null}
        </div>
        {active ? (
          <Button
            size="xs"
            variant="outline"
            disabled={state.settingsReadOnly}
            aria-label={`Cancel ${pack.name} download`}
            onClick={() => void runVoiceCommand({ type: "readback-pack-cancel", pack: pack.id })}
          >
            Cancel download
          </Button>
        ) : (
          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
            {!installed && !pack.damaged && pack.bytes > 0 ? (
              <Button
                size="xs"
                disabled={busy}
                aria-label={
                  pack.runtimeOnly ? `Download runtime for ${pack.name}` : `Download ${pack.name}`
                }
                onClick={() =>
                  void runVoiceCommand({ type: "readback-pack-install", pack: pack.id })
                }
              >
                <DownloadIcon className="size-3.5" />
                {pack.runtimeOnly || pack.external ? "Download runtime" : "Download"}
              </Button>
            ) : null}
            {installed && !selected ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !readback.enabled || !readback.acknowledged}
                aria-label={`Use ${pack.name}`}
                onClick={() =>
                  void runVoiceCommand({
                    type: "readback-configure",
                    preferences: { voice: `neural:${pack.id}:0` },
                  })
                }
              >
                Use this model
              </Button>
            ) : null}
            {selected ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                title="Switch to the system voice and keep the downloaded model"
                aria-label={`Deselect ${pack.name}`}
                onClick={() =>
                  void runVoiceCommand({ type: "readback-configure", preferences: { voice: null } })
                }
              >
                Deselect
              </Button>
            ) : removable ? (
              <Button
                size="icon-xs"
                title="Remove download"
                variant="ghost"
                disabled={busy}
                aria-label={`Remove ${pack.name}`}
                onClick={() => {
                  if (window.confirm(`Remove the saved voice files for “${pack.name}”?`)) {
                    void runVoiceCommand({ type: "readback-pack-remove", pack: pack.id });
                  }
                }}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            ) : null}
            {!installed && !pack.damaged && pack.bytes > 0 ? (
              <HardDriveIcon className="size-3.5 text-muted-foreground" aria-hidden />
            ) : null}
          </div>
        )}
      </VoiceModelCard>
    );
  };
  return (
    <SettingsSection title="Text to speech models">
      <SettingsRow
        title="Installed and available models"
        description="Try English voices locally. Packs download only when you choose Download and use app storage. Sizes include the shared runtime when needed. Choose a speaker under Voice &amp; playback below."
        status={`${readback.packs.filter((pack) => pack.installed && !pack.damaged).length} installed`}
        statusPlacement="below"
        searchTerms={[
          "neural voice packs",
          "text to speech models",
          ...readback.packs.map((pack) => pack.name),
        ]}
      >
        <div className="my-4 space-y-4">
          {featured ? (
            <section
              aria-label={
                featured.recommended ? "Recommended text to speech model" : "Text to speech model"
              }
            >
              <p className="mb-2 text-xs text-muted-foreground">
                Reads replies as they arrive.{" "}
                {featured.installed && !featured.damaged
                  ? "No download required."
                  : featured.bytes > 0
                    ? `${formatBytes(featured.bytes)} to download${featured.runtimeOnly || featured.external ? " for the shared runtime" : ""}.`
                    : "Ready to verify."}
                {state.storage ? ` ${formatBytes(state.storage.freeBytes)} free.` : null}
              </p>
              {renderPack(featured)}
            </section>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {readback.packs.length} text to speech model downloads
            {systemVoices
              ? ` plus ${systemVoices} system ${systemVoices === 1 ? "voice" : "voices"} managed by your operating system`
              : ""}
            .
          </p>
          {others.length ? (
            <ModelBrowser
              label={`Browse all ${readback.packs.length} text to speech models`}
              open={Boolean(
                query.trim() ||
                others.some((pack) => pack.id === download?.id || pack.partial || pack.damaged),
              )}
            >
              {others.map(renderPack)}
            </ModelBrowser>
          ) : null}
        </div>
        {readback.runtimeRemovable ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  "Remove unused voice runtime files? Your voice models will not be removed.",
                )
              ) {
                void runVoiceCommand({ type: "readback-pack-clear-runtime" });
              }
            }}
          >
            Remove unused runtime files
          </Button>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {readback.packError ? (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {readback.packError}
            </p>
          ) : null}
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void runVoiceCommand({ type: "readback-pack-refresh" })}
          >
            Recheck voice packs
          </Button>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
