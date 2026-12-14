import { useContext } from "react";
import { PauseIcon, PlayIcon, Volume2Icon, XIcon } from "lucide-react";
import { Button } from "../ui/button";
import { useVoiceStore } from "../../stores/voice/voice.store";
import { TimelineThreadIdContext } from "../chat/messages/MessagesTimeline.truncatedMessage";
import {
  pauseVoiceReadback,
  readbackError,
  replayVoiceMessage,
  stopVoiceReadback,
  visibleAssistantText,
} from "./voiceReadback";

interface MessageReadback {
  id: string;
  text: string;
  textTruncated?: boolean;
  turnId?: string | null;
  streaming?: boolean;
}

export function MessageReadbackControls({ message }: { message: MessageReadback }) {
  const threadId = useContext(TimelineThreadIdContext);
  const state = useVoiceStore((store) => store.state);
  const readback = state?.readback;
  if (!threadId || !state?.preferences.enabled || !readback?.enabled || !readback.acknowledged) {
    return null;
  }
  const matchesTurn =
    Boolean(message.turnId) && readback.threadId === threadId && readback.turnId === message.turnId;
  const active =
    matchesTurn && (readback.status === "speaking" || readback.status === "summarizing");
  const paused = matchesTurn && readback.status === "paused";
  const error = matchesTurn
    ? (readbackError(threadId, message.turnId) ?? readback.error ?? null)
    : null;

  return (
    <span className="inline-flex items-center gap-1">
      {error ? (
        <span role="status" className="text-xs text-amber-600">
          {error}
        </span>
      ) : null}
      {readback.mode === "full" &&
      message.turnId &&
      !message.streaming &&
      !message.textTruncated &&
      message.text.trim() ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label="Replay assistant message"
          title="Replay this reply"
          onClick={() =>
            void replayVoiceMessage({
              threadId,
              messageId: message.id,
              turnId: message.turnId,
              text: visibleAssistantText(message.text),
            })
          }
        >
          <Volume2Icon className="size-3" />
        </Button>
      ) : null}
      {readback.job && (active || paused) ? (
        <>
          {readback.status === "speaking" || paused ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label={paused ? "Resume assistant playback" : "Pause assistant playback"}
              title={paused ? "Resume playback" : "Pause playback"}
              onClick={() => pauseVoiceReadback(readback.job!, paused ? "resume" : "pause")}
            >
              {paused ? <PlayIcon className="size-3" /> : <PauseIcon className="size-3" />}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Stop assistant playback"
            title="Stop playback"
            onClick={() => stopVoiceReadback(readback.job)}
          >
            <XIcon className="size-3" />
          </Button>
        </>
      ) : null}
    </span>
  );
}
