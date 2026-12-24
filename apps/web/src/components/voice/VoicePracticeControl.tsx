import { MicIcon, SquareIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { createVoiceSessionId } from "../chat/composer/useComposerVoiceOwner";
import { Button } from "../ui/button";

export function VoicePracticeControl() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionStatus, setSessionStatus] = useState<
    "starting" | "listening" | "finalizing" | null
  >(null);
  const [level, setLevel] = useState(0);
  const [preview, setPreview] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const sessionRef = useRef<string | null>(null);

  const clearPractice = useCallback((nextMessage: string | null) => {
    sessionRef.current = null;
    setSessionId(null);
    setSessionStatus(null);
    setLevel(0);
    setPreview("");
    setMessage(nextMessage);
  }, []);

  useEffect(() => {
    const bridge = window.desktopBridge?.voice;
    if (!bridge) return;
    return bridge.subscribe((event) => {
      const currentId = sessionRef.current;
      if (!currentId) return;
      if (event.type === "partial" && event.id === currentId)
        setPreview(event.stable + event.tentative);
      if (event.type === "level" && event.id === currentId) setLevel(event.level);
      if (
        event.type === "state" &&
        event.state.sessionId === currentId &&
        event.state.status !== "idle"
      ) {
        setSessionStatus(event.state.warmingUp ? "listening" : event.state.status);
      }
      if (event.type === "final" && event.id === currentId) {
        clearPractice(`Practice result: ${event.text}`);
      }
      if (event.type === "cancelled" && event.id === currentId) clearPractice(null);
      if (event.type === "error" && (!event.id || event.id === currentId)) {
        clearPractice(event.message);
      }
    });
  }, [clearPractice]);

  useEffect(
    () => () => {
      const id = sessionRef.current;
      sessionRef.current = null;
      if (id)
        void window.desktopBridge?.voice?.command({ type: "cancel", id }).catch(() => undefined);
    },
    [],
  );

  const start = useCallback(async () => {
    const bridge = window.desktopBridge?.voice;
    if (!bridge || sessionRef.current) return;
    const id = createVoiceSessionId();
    sessionRef.current = id;
    setSessionId(id);
    setSessionStatus("starting");
    setLevel(0);
    setMessage(null);
    try {
      await bridge.command({ type: "focus", owner: null });
      if (sessionRef.current !== id) return;
      await bridge.command({ type: "start", id, practice: true });
    } catch (error) {
      if (sessionRef.current !== id) return;
      clearPractice(
        error instanceof Error ? error.message : "Could not start the microphone test.",
      );
    }
  }, [clearPractice]);

  const stop = useCallback(() => {
    const id = sessionRef.current;
    if (!id || sessionStatus !== "listening") return;
    setSessionStatus("finalizing");
    void window.desktopBridge?.voice
      ?.command({ type: "stop", id })
      .catch((error: unknown) =>
        clearPractice(
          error instanceof Error ? error.message : "Could not stop the microphone test.",
        ),
      );
  }, [clearPractice, sessionStatus]);

  const cancel = useCallback(() => {
    const id = sessionRef.current;
    if (!id) return;
    clearPractice(null);
    void window.desktopBridge?.voice?.command({ type: "cancel", id }).catch(() => undefined);
  }, [clearPractice]);

  const meterValue = Math.max(0, Math.min(100, Math.round(level * 100)));

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        {!sessionId ? (
          <Button size="sm" variant="outline" onClick={() => void start()}>
            <MicIcon className="size-3.5" /> Test microphone
          </Button>
        ) : (
          <>
            {sessionStatus === "listening" ? (
              <Button size="sm" variant="destructive" onClick={stop}>
                <SquareIcon className="size-3.5" /> Stop test
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground" role="status">
                {sessionStatus === "finalizing"
                  ? "Finishing practice test…"
                  : "Starting practice test…"}
              </span>
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Cancel microphone test"
              onClick={cancel}
            >
              <XIcon className="size-3.5" />
            </Button>
          </>
        )}
        <div
          role="meter"
          aria-label="Microphone input level"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={meterValue}
          className="h-2 w-32 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-blue-500 transition-[width]"
            style={{ width: `${meterValue}%` }}
          />
        </div>
      </div>
      {preview ? (
        <p className="max-h-24 overflow-y-auto break-words text-sm" aria-label="Practice preview">
          {preview}
        </p>
      ) : null}
      {message ? (
        <div className="flex items-start gap-2">
          <p className="max-h-32 overflow-y-auto break-words text-sm" role="status">
            {message}
          </p>
          <Button size="xs" variant="ghost" onClick={() => setMessage(null)}>
            Clear
          </Button>
        </div>
      ) : null}
      {sessionStatus === "listening" ? (
        <p className="text-xs text-muted-foreground" role="status">
          Practice recording stays out of drafts and is not sent to a provider.
        </p>
      ) : null}
    </div>
  );
}
