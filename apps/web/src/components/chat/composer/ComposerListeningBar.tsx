import { CheckIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { VOICE_WARMING_LABEL, voiceLevelDisplay } from "@bigbud/shared/voiceLevel";
import { useVoiceStore } from "../../../stores/voice/voice.store";
import { runVoiceCommand } from "../../voice/voiceCommands";
import { Button } from "../../ui/button";

export type ComposerVoiceStatus = "starting" | "listening" | "finalizing";

interface ComposerListeningBarProps {
  status: ComposerVoiceStatus;
  onStop: () => void;
  onCancel: () => void;
  preview?: { stable: string; tentative: string } | null | undefined;
  waveform?: boolean | undefined;
}

/** Compact recording status shared by the main, floaty, and Orchestra composers. */
export function ComposerListeningBar({
  status,
  onStop,
  onCancel,
  preview,
  waveform = true,
}: ComposerListeningBarProps) {
  const cleaning = useVoiceStore((s) => s.state?.cleaning);
  const id = useVoiceStore((s) => s.state?.sessionId);
  const warmingUp = useVoiceStore((s) => s.state?.warmingUp) && status === "starting";
  const statusLabel = cleaning
    ? "Cleaning up…"
    : status === "starting"
      ? warmingUp
        ? VOICE_WARMING_LABEL
        : "Starting"
      : status === "finalizing"
        ? "Transcribing after stop"
        : "Listening";
  return (
    <div data-composer-voice-control className="flex min-w-0 items-center gap-2">
      {waveform && id && (status === "listening" || warmingUp) ? (
        <WaveformBars id={id} warming={!!warmingUp} />
      ) : null}
      {cleaning && id ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => void runVoiceCommand({ type: "use-original", id })}
        >
          Use original
        </Button>
      ) : null}
      <div className="min-w-0 flex-1">
        <span className="select-none text-xs text-muted-foreground/80">{statusLabel}</span>
        {preview && status !== "starting" ? (
          <p
            className="max-w-56 truncate text-xs text-muted-foreground"
            aria-label="Live transcription preview"
          >
            <span>{preview.stable}</span>
            {preview.tentative ? (
              <span className="text-foreground/60 italic">{preview.tentative}</span>
            ) : null}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        onPointerDown={(event) => event.preventDefault()}
        onClick={onCancel}
        aria-label="Cancel dictation"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <XIcon className="size-3.5" />
      </button>
      {status === "listening" || warmingUp ? (
        <button
          type="button"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onStop}
          aria-label="Stop dictation and insert text"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border/60 bg-muted/40 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <CheckIcon className="size-3.5" />
        </button>
      ) : null}
      <span className="sr-only" role="status" aria-live="polite">
        {statusLabel}
      </span>
    </div>
  );
}

function WaveformBars({ id, warming }: { id: string; warming: boolean }) {
  const [levels, setLevels] = useState([0, 0, 0, 0, 0]);
  useEffect(
    () =>
      window.desktopBridge?.voice?.subscribe((event) => {
        if (event.type === "level" && event.id === id)
          setLevels((previous) => [...previous.slice(1), voiceLevelDisplay(event.level)]);
      }),
    [id],
  );
  return (
    <span
      className={`flex shrink-0 items-center gap-[3px] ${warming ? "text-warning" : "text-(--subagent)"}`}
      aria-hidden
    >
      {["oldest", "older", "middle", "recent", "latest"].map((slot, index) => (
        <span
          key={slot}
          className="block w-[3px] rounded-full bg-current motion-safe:transition-[height]"
          style={{ height: 4 + (levels[index] ?? 0) * 14 }}
        />
      ))}
    </span>
  );
}
