import { visibleAssistantText } from "@bigbud/shared/voiceReadback";
import { create } from "zustand";
import type { ThreadId } from "@bigbud/contracts";
import type { ReadbackCommand } from "@bigbud/contracts/voice";
import type { ChatMessage } from "~/models/types";
import { useVoiceStore } from "~/stores/voice/voice.store";
import { bytes, replySource, WINDOW_BYTES } from "./voiceReadback.source";

export interface Playback {
  threadId: ThreadId;
  turnId: string;
  sessionEpoch: number;
  backendId: string;
  sequence: number;
  job: string;
  mode: "full" | "summary";
  replay: boolean;
  replayMessageId?: string;
  revision: number;
  sent: string;
  spoken: number;
  abort: AbortController;
  timer?: number;
}

interface Feedback {
  threadId: ThreadId;
  turnId: string;
  replayMessageId?: string;
  pendingJob?: string;
  error?: string;
}
export const usePlaybackFeedback = create<{ value: Feedback | null }>(() => ({ value: null }));
function feedback(turn: Playback, detail: Pick<Feedback, "pendingJob" | "error">) {
  usePlaybackFeedback.setState({
    value: {
      threadId: turn.threadId,
      turnId: turn.turnId,
      ...(turn.replayMessageId ? { replayMessageId: turn.replayMessageId } : {}),
      ...detail,
    },
  });
}

export function command(input: ReadbackCommand) {
  return window.desktopBridge?.voice?.command(input);
}

export function cancel(turn: Playback, reason?: string) {
  if (turn.abort.signal.aborted) return;
  turn.abort.abort();
  window.clearTimeout(turn.timer);
  void command({ type: "readback-stop", job: turn.job })?.catch(() => undefined);
  if (reason) {
    feedback(turn, { error: reason });
    useVoiceStore.getState().setError(reason);
  }
}

export function identity(turn: Playback) {
  const { job, threadId, turnId, sessionEpoch, backendId } = turn;
  return { job, threadId, turnId, sessionEpoch, backendId };
}

function send(
  turn: Playback,
  messageId: string,
  text: string,
  final: boolean,
  sourceOffset = 0,
  summaryOverflow = false,
) {
  if (turn.abort.signal.aborted) return;
  if (!turn.revision) usePlaybackFeedback.setState({ value: null });
  const update = {
    type: "readback" as const,
    ...identity(turn),
    messageId: turn.replayMessageId ?? messageId,
    ...(summaryOverflow ? { summaryOverflow: true as const } : {}),
    sequence: turn.sequence,
    sourceOffset,
    revision: ++turn.revision,
    text,
    final,
    ...(turn.replay ? { replay: true } : { mode: turn.mode }),
  };
  return command(update)?.catch(() => cancel(turn, "Playback unavailable. Retry this reply."));
}

function capacity(turn: Playback, end: number) {
  if (end - turn.spoken <= WINDOW_BYTES) return;
  return new Promise<void>((resolve) => {
    const done = () => {
      unsubscribe();
      turn.abort.signal.removeEventListener("abort", done);
      resolve();
    };
    const unsubscribe = useVoiceStore.subscribe(({ state }) => {
      const view = state?.readback;
      if (view?.job === turn.job && end - turn.spoken <= WINDOW_BYTES) done();
    });
    turn.abort.signal.addEventListener("abort", done, { once: true });
  });
}

async function pageReply(turn: Playback, messages: readonly ChatMessage[], current: () => boolean) {
  if (!turn.revision) {
    feedback(turn, { pendingJob: turn.job });
    turn.abort.signal.addEventListener(
      "abort",
      () => {
        if (usePlaybackFeedback.getState().value?.pendingJob === turn.job)
          usePlaybackFeedback.setState({ value: null });
      },
      { once: true },
    );
  }
  let prefix = turn.sent;
  let offset = bytes(prefix);
  let lastId = messages[0]!.id;
  try {
    for await (const part of replySource(turn.threadId, messages, current)) {
      if (!current()) return;
      lastId = part.id;
      const overlap = Math.min(prefix.length, part.text.length);
      if (prefix.slice(0, overlap) !== part.text.slice(0, overlap))
        throw new Error("Changed prefix");
      prefix = prefix.slice(overlap);
      const text = part.text.slice(overlap);
      if (!text) continue;
      const end = offset + bytes(text);
      await capacity(turn, end);
      if (!current()) return;
      await send(turn, part.id, text, false, offset);
      offset = end;
    }
    if (!current()) return;
    if (prefix) throw new Error("Missing prefix");
    if (offset) await send(turn, lastId, "", true, offset);
    else cancel(turn);
  } catch {
    cancel(turn, "Could not verify the full reply. Reload the chat and retry playback.");
  }
}

export function play(
  turn: Playback,
  messages: readonly ChatMessage[],
  final: boolean,
  current: () => boolean,
) {
  if (!messages.length || !current()) return;
  let text = "";
  let size = 0;
  for (const [index, message] of messages.entries()) {
    if (index) {
      text += "\n\n";
      size += 2;
    }
    if (!message.textTruncated && message.text.length <= WINDOW_BYTES) {
      const visible = visibleAssistantText(message.text, !message.streaming);
      size += bytes(visible);
      if (size <= WINDOW_BYTES) {
        text += visible;
        continue;
      }
    }
    // Retract stale pending speech immediately, even when the authoritative
    // replacement itself overflows. Do not enqueue unverified preview text.
    if (turn.sent && !text.startsWith(turn.sent)) {
      const prefix = text + visibleAssistantText(message.text.slice(0, WINDOW_BYTES), false);
      if (!prefix.startsWith(turn.sent)) {
        let same = 0;
        while (same < prefix.length && prefix[same] === turn.sent[same]) same++;
        if (same && /[\uD800-\uDBFF]/.test(turn.sent[same - 1]!)) same--;
        void revise(turn, message.id, turn.sent.slice(0, same), false);
        if (!current()) return;
      }
    }
    if (!final) return;
    if (turn.mode === "summary" && !turn.replay)
      return send(turn, messages.at(-1)!.id, "", true, 0, true);
    return pageReply(turn, messages, current);
  }
  return revise(turn, messages.at(-1)!.id, text, final);
}

function revise(turn: Playback, messageId: string, text: string, final: boolean) {
  if (!turn.sent && !text.trim()) return;
  if (!final && turn.sent === text) return;
  if (turn.spoken && !text.startsWith(turn.sent)) {
    const encoder = new TextEncoder();
    const before = encoder.encode(turn.sent);
    const after = encoder.encode(text);
    if (before.subarray(0, turn.spoken).some((byte, index) => after[index] !== byte)) {
      return cancel(turn, "Reply changed during playback. Replay the updated reply.");
    }
  }
  turn.sent = text;
  return send(turn, messageId, text, final);
}
