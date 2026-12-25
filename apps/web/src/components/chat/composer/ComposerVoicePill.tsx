import {
  CheckIcon,
  MicIcon,
  PauseIcon,
  PlayIcon,
  SquareIcon,
  Volume2Icon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { VOICE_WARMING_LABEL, voiceLevelDisplay } from "@bigbud/shared/voiceLevel";
import { SpeakingRatePopover } from "../../voice/SpeakingRate";
import { cn } from "~/lib/utils";
import type { ComposerVoiceStatus } from "./ComposerListeningBar";
import { composerPillStyles } from "./ComposerSurface.styles";
import "./ComposerVoicePill.css";

type Status = ComposerVoiceStatus | "paused" | "speaking";
interface Props {
  status: Status;
  sessionId: string | null;
  waveform: boolean;
  warming: boolean;
  cleaning: boolean;
  preview: { stable: string; tentative: string } | null;
  playbackJob: string | undefined;
  rate: number;
  fixedRate: boolean;
  onStop: () => void;
  onCancel: () => void;
  onPause: () => void;
  onOriginal: () => void;
}

function Elapsed({ paused }: { paused: boolean }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [paused]);
  return (
    <span className="text-xs tabular-nums text-white/80">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

const bars = Array.from({ length: 120 }, (_, i) => i);
function Waveform({
  sessionId,
  status,
  warming,
}: Pick<Props, "sessionId" | "status"> & { warming?: boolean | undefined }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (status !== "listening" || !sessionId) return;
    const levels = new Float32Array(bars.length);
    return window.desktopBridge?.voice?.subscribe((event) => {
      if (event.type !== "level" || event.id !== sessionId || !ref.current) return;
      const nodes = ref.current.children;
      levels.copyWithin(0, 1);
      levels[levels.length - 1] = voiceLevelDisplay(event.level);
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes.item(i) as HTMLElement;
        node.style.transform = `scaleY(${0.14 + 0.86 * levels[levels.length - nodes.length + i]!})`;
      }
    });
  }, [sessionId, status]);
  return (
    <span
      className={`composer-voice-wave${warming ? " text-warning" : ""}`}
      aria-hidden="true"
      ref={ref}
      data-status={status}
    >
      {bars.map((i) => (
        <span key={i} style={{ animationDelay: `-${(i * 137) % 1100}ms` }} />
      ))}
    </span>
  );
}

const button =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white";
export function ComposerVoicePill({
  status,
  sessionId,
  waveform,
  warming,
  cleaning,
  preview,
  playbackJob,
  rate,
  fixedRate,
  onCancel,
  onStop,
  onPause,
  onOriginal,
}: Props) {
  const pill = useRef<HTMLDivElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const stopWasFocused = useRef(false);
  const stopButtonRef = useCallback((button: HTMLButtonElement | null) => {
    stopButton.current = button;
    if (!button && stopWasFocused.current) {
      stopWasFocused.current = false;
      pill.current?.focus({ preventScroll: true });
    }
  }, []);
  const paused = status === "paused";
  const playback = paused || status === "speaking";
  const label = playback
    ? paused
      ? "Paused"
      : "Speaking"
    : cleaning
      ? "Cleaning up…"
      : warming
        ? VOICE_WARMING_LABEL
        : status === "starting"
          ? "Starting…"
          : status === "finalizing"
            ? "Transcribing…"
            : "Listening";
  const Icon = playback ? Volume2Icon : MicIcon;
  return (
    <div
      ref={pill}
      tabIndex={-1}
      className={cn(
        "@container w-full min-w-0 border border-white/15 bg-neutral-900 text-sm text-white shadow-sm outline-none",
        composerPillStyles.shape,
        composerPillStyles.row,
      )}
      onPointerDown={(event) => event.preventDefault()}
      onFocusCapture={(event) => {
        stopWasFocused.current = (event.target as HTMLElement) === stopButton.current;
      }}
      onBlurCapture={(event) => {
        if (event.relatedTarget !== null) {
          stopWasFocused.current = false;
          return;
        }
        queueMicrotask(() => {
          if (stopButton.current && document.activeElement !== stopButton.current)
            stopWasFocused.current = false;
        });
      }}
    >
      <button
        className={button}
        type="button"
        aria-label={playback ? "Dismiss playback" : "Cancel dictation"}
        onClick={onCancel}
      >
        <XIcon className="size-4" />
      </button>
      <div
        className={`flex min-w-0 flex-1 items-center gap-2 ${playback ? "text-(--info)" : "text-(--subagent)"}`}
      >
        <Icon aria-hidden className="size-5 shrink-0" />
        <span
          role="status"
          className={
            waveform && (status === "listening" || playback)
              ? "sr-only"
              : "truncate text-xs text-white"
          }
        >
          {label}
        </span>
        {preview && (preview.stable || preview.tentative) ? (
          <span
            aria-label="Live transcription preview"
            className="max-w-[50%] truncate text-xs text-white"
          >
            {preview.stable}
            <em className="text-white/70">{preview.tentative}</em>
          </span>
        ) : null}
        {waveform ? (
          <Waveform
            sessionId={sessionId}
            status={warming ? "listening" : status}
            warming={warming}
          />
        ) : null}
      </div>
      {cleaning && sessionId ? (
        <button className="text-xs hover:underline" type="button" onClick={onOriginal}>
          Use original
        </button>
      ) : (
        <Elapsed paused={paused || status === "finalizing"} />
      )}
      {playback ? (
        <>
          {playbackJob && !fixedRate ? <SpeakingRatePopover job={playbackJob} rate={rate} /> : null}
          <button
            type="button"
            className={button}
            aria-label={paused ? "Resume assistant playback" : "Pause assistant playback"}
            onClick={onPause}
          >
            {paused ? <PlayIcon className="size-4" /> : <PauseIcon className="size-4" />}
          </button>
        </>
      ) : null}
      {playback || status === "listening" || warming ? (
        <button
          ref={stopButtonRef}
          type="button"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-white text-neutral-950 hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          aria-label={playback ? "Stop assistant playback" : "Stop dictation and insert text"}
          onClick={onStop}
        >
          {playback ? (
            <SquareIcon className="size-3.5 fill-current" />
          ) : (
            <CheckIcon className="size-5" />
          )}
        </button>
      ) : null}
    </div>
  );
}
