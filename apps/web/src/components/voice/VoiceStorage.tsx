import type { VoiceState } from "@bigbud/contracts/voice";
import { isMacDesktopApp } from "../../lib/macDesktopApp";
import { Button } from "../ui/button";
import { runVoiceCommand } from "./voiceCommands";

const size = (n: number) =>
  `${(n / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
export function VoiceStorage({ state }: { state: VoiceState }) {
  const s = state.storage;
  if (!s) return null;
  const disabled = state.status !== "idle" || !!state.download || state.scanning;
  const name = (key: string) => state.models.find((a) => a.id === key)?.name ?? key;
  return (
    <details className="mt-3 rounded-lg border px-3 py-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        {size(s.managedBytes)} used by bigbud · {size(s.freeBytes)} free
      </summary>
      <p className="my-2">
        {isMacDesktopApp()
          ? "External files and macOS speech assets are not included."
          : "External files are not included."}{" "}
        Forgetting a folder never deletes its files.
      </p>
      {s.folders.map((folder) => (
        <div className="flex items-center justify-between gap-2" key={folder.id}>
          <span className="truncate">{folder.name}</span>
          <Button
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() =>
              void runVoiceCommand({ type: "storage", action: "forget-folder", key: folder.id })
            }
          >
            Forget folder
          </Button>
        </div>
      ))}
      {s.forgotten.map((key) => (
        <div key={key} className="flex items-center justify-between">
          <span>{name(key)}</span>
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => void runVoiceCommand({ type: "storage", action: "restore", key })}
          >
            Discover again
          </Button>
        </div>
      ))}
      {Object.entries(s.partials).map(([key, bytes]) => (
        <div key={key} className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {name(key)} · {size(bytes)} downloaded
          </span>
          <Button
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => void runVoiceCommand({ type: "install", model: key })}
          >
            Resume
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => {
              if (window.confirm(`Discard the unfinished ${name(key)} download?`))
                void runVoiceCommand({ type: "storage", action: "discard", key });
            }}
          >
            Discard
          </Button>
        </div>
      ))}
    </details>
  );
}
