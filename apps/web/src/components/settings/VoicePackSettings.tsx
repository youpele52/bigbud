import type { VoiceState } from "@bigbud/contracts/voice";
import { formatBytes } from "@bigbud/shared/bytes";

import { Button } from "../ui/button";
import { runVoiceCommand } from "../voice/voiceCommands";
import { SettingsRow } from "./settingsLayout";

export function VoicePackSettings({ state }: { state: VoiceState | null }) {
  const readback = state?.readback;
  if (!state || !readback?.packs || (!readback.packs.length && !readback.packError)) return null;
  const download = readback.packDownload;
  const busy = state.settingsReadOnly || Boolean(download) || readback.status !== "idle";

  return (
    <SettingsRow
      title="Optional neural voice packs"
      description="Try English voices locally. Packs download only when you choose Download and use app storage. Sizes include the shared runtime when needed. Choose a speaker under Voice above."
      searchTerms={readback.packs.map((pack) => pack.name)}
    >
      <ul className="mt-2 divide-y divide-border">
        {readback.packs.map((pack) => {
          const selected = readback.voice?.startsWith(`neural:${pack.id}:`);
          const installed = pack.installed && !pack.damaged;
          const removable =
            !pack.external && (installed || pack.runtimeOnly || pack.damaged || pack.partial);
          const active = download?.id === pack.id ? download : null;
          return (
            <li key={pack.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-medium">{pack.name}</h3>
                  {pack.recommended ? (
                    <span className="rounded-full bg-blue-500/10 px-2 py-0.5 text-xs text-blue-600 dark:text-blue-400">
                      Recommended
                    </span>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  {pack.bytes > 0 ? `${formatBytes(pack.bytes)} · ` : null}
                  {pack.speakers} {pack.speakers === 1 ? "speaker" : "speakers"} · {pack.license}
                  {pack.external ? " · Local folder (read-only)" : ""}
                  {pack.runtimeOnly ? " · Model verified" : null}
                  {installed ? (selected ? " · In use" : " · Installed") : null}
                </p>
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
                  onClick={() =>
                    void runVoiceCommand({ type: "readback-pack-cancel", pack: pack.id })
                  }
                >
                  Cancel
                </Button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {!installed && !pack.damaged && pack.bytes > 0 ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      aria-label={
                        pack.runtimeOnly
                          ? `Download runtime for ${pack.name}`
                          : `Download ${pack.name}`
                      }
                      onClick={() =>
                        void runVoiceCommand({ type: "readback-pack-install", pack: pack.id })
                      }
                    >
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
                      Use
                    </Button>
                  ) : null}
                  {removable && selected ? (
                    <span className="text-xs text-muted-foreground">
                      Choose another voice to remove this pack.
                    </span>
                  ) : removable ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      aria-label={`Remove ${pack.name}`}
                      onClick={() => {
                        if (window.confirm(`Remove the saved voice files for “${pack.name}”?`)) {
                          void runVoiceCommand({ type: "readback-pack-remove", pack: pack.id });
                        }
                      }}
                    >
                      Remove
                    </Button>
                  ) : null}
                </div>
              )}
            </li>
          );
        })}
      </ul>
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
  );
}
