import { useContext } from "react";
import { PauseIcon, PlayIcon, Volume2Icon, XIcon } from "lucide-react";
import { Button } from "../ui/button";
import { useVoiceStore } from "../../stores/voice/voice.store";
import { TimelineThreadIdContext } from "../chat/messages/MessagesTimeline.truncatedMessage";
import {
  canReadFailedSummary,
  pauseVoiceReadback,
  replayVoiceMessage,
  stopVoiceReadback,
} from "./voiceReadback";
import { usePlaybackFeedback } from "./voiceReadback.playback";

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
  const feedback = usePlaybackFeedback(({ value }) =>
    value?.threadId === threadId &&
    value?.turnId === message.turnId &&
    (!value?.replayMessageId || value.replayMessageId === message.id)
      ? value
      : null,
  );
  const readback = state?.readback;
  if (!threadId || !state?.preferences.enabled || !readback?.enabled || !readback.acknowledged) {
    return null;
  }
  const matchesTurn =
    Boolean(message.turnId) &&
    readback.threadId === threadId &&
    readback.turnId === message.turnId &&
    (!readback.replayMessageId || readback.replayMessageId === message.id);
  const active =
    matchesTurn && (readback.status === "speaking" || readback.status === "summarizing");
  const paused = matchesTurn && readback.status === "paused";
  const job = feedback?.pendingJob ?? (active || paused ? readback.job : undefined);
  const error = feedback?.error ?? (matchesTurn ? readback.error : null);

  const retry = canReadFailedSummary(readback, threadId, message.turnId, message.id);
  const canReplay =
    (readback.mode === "full" || (retry && !job)) &&
    message.turnId &&
    !message.streaming &&
    (retry || message.textTruncated || message.text.trim());
  if (!job && !error && !canReplay) return null;

  return (
    <span role="group" aria-label="Assistant playback" className="inline-flex items-center gap-2">
      {error ? (
        <span role="status" className="text-xs text-amber-600">
          {error}
        </span>
      ) : null}
      {canReplay ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-label={retry ? "Read full response" : "Replay assistant message"}
          title={retry ? "Read full response" : "Replay this reply"}
          onClick={() =>
            void replayVoiceMessage({
              threadId,
              messageId: message.id,
              turnId: message.turnId,
            })
          }
        >
          <Volume2Icon className="size-3" />
          {retry ? "Read full response" : null}
        </Button>
      ) : null}
      {job ? (
        <>
          {!feedback?.pendingJob && (readback.status === "speaking" || paused) ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-label={paused ? "Resume assistant playback" : "Pause assistant playback"}
              title={paused ? "Resume playback" : "Pause playback"}
              onClick={() => pauseVoiceReadback(job, paused ? "resume" : "pause")}
            >
              {paused ? <PlayIcon className="size-3" /> : <PauseIcon className="size-3" />}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label="Stop assistant playback"
            title="Stop playback"
            onClick={() => stopVoiceReadback(job)}
          >
            <XIcon className="size-3" />
          </Button>
        </>
      ) : null}
    </span>
  );
}
