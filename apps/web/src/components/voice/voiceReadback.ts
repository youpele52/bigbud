import type { MessageId, OrchestrationEvent, ThreadId } from "@bigbud/contracts";
import type { ReadbackState } from "@bigbud/contracts/voice";
import { subscribeBackendScope } from "~/rpc/backendScope.state";
import { useStore } from "~/stores/main";
import { useVoiceStore } from "~/stores/voice/voice.store";

import { cancel, command, identity, play, type Playback } from "./voiceReadback.playback";
import { backendId, foregroundOwner } from "./voiceReadback.source";

interface LiveTurn extends Playback {
  ids: Set<MessageId>;
  settled: boolean;
  finalized: boolean;
}

type Observer = (events: ReadonlyArray<OrchestrationEvent>, threadId: ThreadId | null) => void;
let observer: Observer | null = null;
let active: LiveTurn | null = null;
const seen = new Set<string>();
const threadFor = (id: ThreadId) => useStore.getState().threads.find((thread) => thread.id === id);

function allowedMode() {
  const state = useVoiceStore.getState().state;
  if (
    !foregroundOwner() ||
    !state?.preferences.enabled ||
    state.settingsReadOnly ||
    state.preferences.paused ||
    state.status !== "idle" ||
    !state.readback?.enabled ||
    !state.readback.acknowledged
  )
    return null;
  return state.readback.mode;
}

function current(turn: LiveTurn) {
  if (turn.abort.signal.aborted || turn !== active) return false;
  const thread = threadFor(turn.threadId);
  const mode = allowedMode();
  if (
    !mode ||
    (turn.replay && mode !== turn.mode) ||
    backendId() !== turn.backendId ||
    !thread ||
    (thread.session?.sessionEpoch ?? 0) !== turn.sessionEpoch
  ) {
    cancel(turn);
    return false;
  }
  return true;
}

function remember(backend: string, threadId: ThreadId, sessionEpoch: number, turnId: string) {
  const key = JSON.stringify([backend, threadId, sessionEpoch, turnId]);
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > 256) seen.delete(seen.values().next().value!);
  return true;
}

// A fresh observer or a cancelled delivery must not adopt a running snapshot.
function fenceRunning() {
  const backend = backendId();
  if (!backend) return;
  for (const thread of useStore.getState().threads) {
    const session = thread.session;
    if (session?.activeTurnId && session.sessionEpoch !== undefined)
      remember(backend, thread.id, session.sessionEpoch, session.activeTurnId);
  }
}

function start(
  threadId: ThreadId,
  turnId: string,
  sessionEpoch: number,
  sequence: number,
  replay: boolean,
) {
  const backend = backendId();
  if (!backend) return;
  if (!replay && !remember(backend, threadId, sessionEpoch, turnId)) return;
  if (active) cancel(active);
  const mode = allowedMode();
  if (!mode) return;
  const turn: LiveTurn = {
    threadId,
    turnId,
    sessionEpoch,
    sequence,
    backendId: backend,
    job: crypto.randomUUID(),
    mode,
    replay,
    revision: 0,
    sent: "",
    spoken: 0,
    abort: new AbortController(),
    ids: new Set(),
    settled: replay,
    finalized: replay,
  };
  active = turn;
  if (!current(turn)) return;
  if (mode === "summary" && backend !== "local") {
    cancel(turn, "Summary unavailable. A verified local backend is required.");
    return;
  }
  if (!replay)
    void command({ type: "readback-begin", ...identity(turn) })?.catch(() => cancel(turn));
  return turn;
}

function update(turn: LiveTurn, finalize = false) {
  if (!current(turn) || turn.finalized || (!finalize && turn.mode === "summary")) return;
  const messages = threadFor(turn.threadId)!.messages.filter(
    (message) => message.role === "assistant" && message.turnId === turn.turnId,
  );
  const byId = new Map(messages.map((message) => [message.id, message]));
  if (byId.size !== messages.length || [...turn.ids].some((id) => !byId.has(id))) {
    cancel(turn, "Could not verify the reply. Reload the chat and retry playback.");
    return;
  }
  if (finalize) {
    if (
      !messages.length ||
      messages.some((message) => message.streaming || !turn.ids.has(message.id))
    )
      return;
    window.clearTimeout(turn.timer);
    turn.finalized = true;
  }
  const ordered = [...turn.ids].map((id) => byId.get(id)!);
  void play(turn, ordered, turn.finalized, () => current(turn));
}

function apply(event: OrchestrationEvent, threadId: ThreadId | null) {
  if (event.type === "thread.session-set") {
    const { activeTurnId, status, sessionEpoch } = event.payload.session;
    if (event.payload.threadId !== threadId) {
      const backend = backendId();
      if (backend && activeTurnId && sessionEpoch !== undefined)
        remember(backend, event.payload.threadId, sessionEpoch, activeTurnId);
      return;
    }
    if (active && !active.abort.signal.aborted && event.sequence <= active.sequence) return;
    if (
      active &&
      (sessionEpoch !== active.sessionEpoch || ["error", "stopped", "interrupted"].includes(status))
    )
      cancel(active);
    if (status === "running" && activeTurnId && sessionEpoch !== undefined) {
      start(event.payload.threadId, activeTurnId, sessionEpoch, event.sequence, false);
    }
    return;
  }
  const turn = active;
  if (
    !turn ||
    turn.abort.signal.aborted ||
    event.sequence <= turn.sequence ||
    !("threadId" in event.payload) ||
    event.payload.threadId !== turn.threadId
  )
    return;
  if (
    event.type === "thread.turn-start-requested" ||
    event.type === "thread.turn-interrupt-requested" ||
    event.type === "thread.session-stop-requested" ||
    (event.type === "thread.message-sent" && event.payload.role === "user")
  ) {
    cancel(turn);
    return;
  }
  if (
    !turn.replay &&
    event.type === "thread.turn-settled" &&
    event.payload.turnId === turn.turnId &&
    (event.payload.sessionEpoch !== turn.sessionEpoch || event.payload.outcome !== "completed")
  )
    return cancel(turn);
  if (turn.replay || turn.finalized) {
    if (
      event.type === "thread.message-sent" &&
      event.payload.role === "assistant" &&
      event.payload.turnId === turn.turnId &&
      (!turn.replay || turn.mode === "summary" || turn.ids.has(event.payload.messageId))
    )
      cancel(turn, "Reply changed. Replay the updated reply.");
    return;
  }
  if (
    event.type === "thread.message-sent" &&
    event.payload.role === "assistant" &&
    event.payload.turnId === turn.turnId
  ) {
    turn.sequence = event.sequence;
    turn.ids.add(event.payload.messageId);
    update(turn);
  } else if (
    event.type === "thread.turn-settled" &&
    event.payload.turnId === turn.turnId &&
    event.payload.sessionEpoch === turn.sessionEpoch &&
    !turn.settled
  ) {
    turn.sequence = event.sequence;
    turn.settled = true;
    // Settlement has no final message count. Keep the existing two-second
    // reconciliation window open even when the first message is already done.
    // Full can still stream; no summary or final page is sent until the deadline.
    turn.timer = window.setTimeout(() => {
      update(turn, true);
      if (!turn.finalized)
        cancel(turn, "Reply did not finish. Retry playback when it is complete.");
    }, 2000);
  }
}

export function setVoiceReadbackObserver(next: Observer): () => void {
  fenceRunning();
  observer = next;
  const unsubscribeBackend = subscribeBackendScope(() => stopVoiceReadback());
  const unsubscribe = useVoiceStore.subscribe(({ state }, previous) => {
    const turn = active;
    if (!turn || turn.abort.signal.aborted) return;
    if (!current(turn)) return;
    const view = state?.readback;
    if (previous.state?.readback?.job === turn.job && view?.job !== turn.job) {
      turn.abort.abort();
      window.clearTimeout(turn.timer);
    } else if (view?.job === turn.job) {
      turn.spoken = Math.max(turn.spoken, view.spokenBytes ?? 0);
    }
  });
  return () => {
    unsubscribeBackend();
    unsubscribe();
    if (observer !== next) return;
    observer = null;
    if (active) cancel(active);
    active = null;
  };
}

export function publishVoiceReadbackEvents(
  events: ReadonlyArray<OrchestrationEvent>,
  visibleThreadId: ThreadId | null,
) {
  if (
    !visibleThreadId ||
    (typeof document !== "undefined" && (document.hidden || !document.hasFocus()))
  ) {
    stopVoiceReadback();
    return;
  }
  observer?.(events, visibleThreadId);
}

export function observeVoiceReadbackEvents(
  events: ReadonlyArray<OrchestrationEvent>,
  visibleThreadId: ThreadId | null,
) {
  if (active && active.threadId !== visibleThreadId) cancel(active);
  for (const event of events) apply(event, visibleThreadId);
}

export function stopVoiceReadback(job?: string) {
  if (!job && observer) fenceRunning();
  if (active && (!job || job === active.job)) cancel(active);
  const target = job ?? useVoiceStore.getState().state?.readback?.job;
  if (target && active?.job !== target)
    void command({ type: "readback-stop", job: target })?.catch(() => undefined);
}

export function pauseVoiceReadback(job: string, action: "pause" | "resume") {
  void command({ type: action === "pause" ? "readback-pause" : "readback-resume", job })?.catch(
    () => undefined,
  );
}

export function canReadFailedSummary(
  view: ReadbackState | undefined,
  threadId: ThreadId,
  turnId: string | null | undefined,
  messageId: string,
) {
  return (
    view?.mode === "summary" &&
    view.status === "idle" &&
    view.threadId === threadId &&
    view.turnId === turnId &&
    view.replayMessageId === messageId &&
    view.summaryRecovery === true
  );
}

export async function replayVoiceMessage(input: {
  threadId: ThreadId;
  messageId: string;
  turnId: string | null | undefined;
}) {
  const retry = canReadFailedSummary(
    useVoiceStore.getState().state?.readback,
    input.threadId,
    input.turnId,
    input.messageId,
  );
  const thread = threadFor(input.threadId);
  const message = thread?.messages.find((entry) => entry.id === input.messageId);
  if (
    !thread ||
    !message ||
    message.role !== "assistant" ||
    message.streaming ||
    !input.turnId ||
    message.turnId !== input.turnId ||
    allowedMode() !== (retry ? "summary" : "full")
  )
    return;
  const messages = retry
    ? thread.messages.filter((entry) => entry.role === "assistant" && entry.turnId === input.turnId)
    : [message];
  if (messages.some((entry) => entry.streaming) || messages.at(-1)?.id !== message.id) return;
  const turn = start(thread.id, input.turnId, thread.session?.sessionEpoch ?? 0, 0, true);
  if (turn) {
    turn.replayMessageId = message.id;
    for (const entry of messages) turn.ids.add(entry.id);
    await play(turn, messages, true, () => current(turn));
  }
}
