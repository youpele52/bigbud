import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { useVoiceStore } from "../../../stores/voice/voice.store";
import { hasFixedRate } from "../../voice/speakingRate.logic";
import { pauseVoiceReadback, stopVoiceReadback } from "../../voice/voiceReadback";
import { runVoiceCommand } from "../../voice/voiceCommands";
import type { ComposerVoiceStatus } from "./ComposerListeningBar";
import { ComposerVoicePill } from "./ComposerVoicePill";

interface Props {
  children: ReactNode;
  className: string;
  threadId?: string | undefined;
  recording: ComposerVoiceStatus | null;
  preview: { stable: string; tentative: string } | null;
  onFocusChange: (focused: boolean) => void;
  onCancel: () => void;
  onStop: () => void;
}

export function ComposerVoiceFrame({
  children,
  className,
  threadId,
  recording,
  preview,
  onFocusChange,
  onCancel,
  onStop,
}: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const readback = useVoiceStore(({ state }) =>
    threadId && state?.readback?.threadId === threadId ? state.readback : null,
  );
  const sessionId = useVoiceStore(({ state }) => (recording ? state?.sessionId : null));
  const cleaning = useVoiceStore(({ state }) => recording && state?.cleaning);
  const warming = useVoiceStore(({ state }) => recording === "starting" && state?.warmingUp);
  const waveform = useVoiceStore(({ state }) => state?.preferences.waveform ?? true);
  const playback =
    readback?.job && (readback.status === "speaking" || readback.status === "paused")
      ? readback
      : null;
  const active = Boolean(recording || playback);

  const priorFocus = useRef<HTMLElement | null>(null);
  const pill = useCallback((controls: HTMLDivElement | null) => {
    const surface = frame.current;
    if (!surface || !controls) return;
    const previous = document.activeElement;
    if (previous instanceof HTMLElement && surface.contains(previous)) {
      priorFocus.current = previous;
      controls.focus({ preventScroll: true });
    }
    surface.hidden = true;
    return () => {
      if (!controls.contains(document.activeElement)) priorFocus.current = null;
    };
  }, []);

  // Strict Mode replays ref cleanup during recording. Restore only after the pill actually leaves.
  useLayoutEffect(() => {
    const surface = frame.current;
    if (active || !surface?.hidden) return;
    surface.hidden = false;
    const previous = priorFocus.current;
    priorFocus.current = null;
    if (document.activeElement !== document.body) return;
    onFocusChange(false);
    if (previous && surface.contains(previous)) previous.focus({ preventScroll: true });
  }, [active, onFocusChange]);

  const job = playback?.job;
  const paused = playback?.status === "paused";
  return (
    <>
      <div ref={frame} className={className}>
        {children}
      </div>
      {active ? (
        <div
          ref={pill}
          tabIndex={-1}
          data-composer-voice-control
          data-composer-voice-pill={recording ? "listening" : "speaking"}
          className="w-full min-w-0 outline-none"
          onFocus={() => onFocusChange(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) onFocusChange(false);
          }}
        >
          <ComposerVoicePill
            key={recording ? "dictation" : job}
            status={recording ?? (paused ? "paused" : "speaking")}
            waveform={waveform}
            preview={recording ? preview : null}
            sessionId={sessionId ?? null}
            cleaning={Boolean(cleaning)}
            warming={Boolean(warming)}
            playbackJob={job}
            rate={playback?.rate ?? 1}
            fixedRate={hasFixedRate(playback)}
            onCancel={recording ? onCancel : () => stopVoiceReadback(job)}
            onStop={recording ? onStop : () => stopVoiceReadback(job)}
            onPause={() => {
              if (job) pauseVoiceReadback(job, paused ? "resume" : "pause");
            }}
            onOriginal={() => {
              if (sessionId) void runVoiceCommand({ type: "use-original", id: sessionId });
            }}
          />
        </div>
      ) : null}
    </>
  );
}
