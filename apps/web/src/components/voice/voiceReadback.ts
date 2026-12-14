import type { OrchestrationEvent, ThreadId } from "@bigbud/contracts";
import type { ReadbackCommand, VoiceState } from "@bigbud/contracts/voice";
import { deriveAutomationAssistantDisplayState } from "~/lib/automation";
import { useStore } from "~/stores/main";
import { useVoiceStore } from "~/stores/voice/voice.store";

type ReadbackMode = NonNullable<VoiceState["readback"]>["mode"];

interface LiveTurn {
  threadId: ThreadId;
  turnId: string;
  sessionEpoch: number;
  job: string;
  revision: number;
  messages: Map<string, string>;
  mode: ReadbackMode;
  settled: boolean;
  cancelled: boolean;
  sentText: string;
  settlementTimer?: number;
}

const MAX_READBACK_BYTES = 64 * 1024;
const MAX_TRACKED_TURNS = 16;
const MAX_SETTLED_TURNS = 128;
const liveTurns = new Map<string, LiveTurn>();
const settledTurns = new Set<string>();
const readbackErrors = new Map<string, string>();
let observer:
  | ((events: ReadonlyArray<OrchestrationEvent>, threadId: ThreadId | null) => void)
  | null = null;

const turnKey = (threadId: string, sessionEpoch: number, turnId: string) =>
  `${threadId}:${sessionEpoch}:${turnId}`;
const messageTurnKey = (threadId: string, turnId: string) => `${threadId}:${turnId}`;

export function readbackError(threadId: string, turnId: string | null | undefined): string | null {
  return turnId ? (readbackErrors.get(messageTurnKey(threadId, turnId)) ?? null) : null;
}

function stateAllowsReadback(): { mode: ReadbackMode } | null {
  const state = useVoiceStore.getState().state as VoiceState | null;
  if (
    !state ||
    !state.preferences.enabled ||
    state.preferences.paused ||
    state.status !== "idle" ||
    !state.readback?.enabled ||
    !state.readback.acknowledged
  ) {
    return null;
  }
  return { mode: state.readback.mode };
}

function readbackCommand(command: ReadbackCommand): Promise<void> {
  const bridge = window.desktopBridge?.voice;
  if (!bridge) return Promise.resolve();
  return bridge.command(command).catch(() => undefined);
}

function utf8Size(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function messageText(turn: LiveTurn): string {
  return [...turn.messages.values()].join("\n\n");
}

export function visibleAssistantText(text: string): string {
  const display = deriveAutomationAssistantDisplayState(text);
  return display.request ? display.visibleText : text;
}

function cancelTurn(turn: LiveTurn): void {
  if (turn.cancelled) return;
  turn.cancelled = true;
  if (turn.settlementTimer !== undefined) window.clearTimeout(turn.settlementTimer);
  void readbackCommand({ type: "readback-stop", job: turn.job });
}

function pruneTurns(): void {
  while (liveTurns.size > MAX_TRACKED_TURNS) {
    const oldest = liveTurns.entries().next().value as [string, LiveTurn] | undefined;
    if (!oldest) return;
    cancelTurn(oldest[1]);
    liveTurns.delete(oldest[0]);
  }
}

function rememberSettled(key: string): void {
  settledTurns.add(key);
  while (settledTurns.size > MAX_SETTLED_TURNS) {
    const oldest = settledTurns.values().next().value;
    if (oldest === undefined) return;
    settledTurns.delete(oldest);
  }
}

function setTurnError(turn: LiveTurn, message: string): void {
  readbackErrors.set(messageTurnKey(turn.threadId, turn.turnId), message);
  while (readbackErrors.size > MAX_SETTLED_TURNS) {
    const oldest = readbackErrors.keys().next().value;
    if (oldest === undefined) return;
    readbackErrors.delete(oldest);
  }
  useVoiceStore.getState().setError(message);
}

function dispatch(turn: LiveTurn, text: string, final: boolean, replay = false): void {
  if (turn.cancelled) return;
  if (!stateAllowsReadback()) {
    cancelTurn(turn);
    return;
  }
  if (!text.trim()) return;
  if (utf8Size(text) > MAX_READBACK_BYTES) {
    setTurnError(turn, "Reply exceeds the 64 KiB readback limit; playback stopped.");
    cancelTurn(turn);
    return;
  }
  if (turn.sentText && !text.startsWith(turn.sentText)) {
    setTurnError(turn, "Reply changed during playback; playback stopped.");
    cancelTurn(turn);
    return;
  }
  if (text === turn.sentText && !final) return;
  turn.sentText = text;
  turn.revision += 1;
  void readbackCommand({
    type: "readback",
    job: turn.job,
    threadId: turn.threadId,
    turnId: turn.turnId,
    sessionEpoch: turn.sessionEpoch,
    revision: turn.revision,
    text,
    final,
    ...(!replay ? { mode: turn.mode } : {}),
    ...(replay ? { replay: true } : {}),
  });
}

function finalizeSettledTurn(turn: LiveTurn): void {
  const key = turnKey(turn.threadId, turn.sessionEpoch, turn.turnId);
  if (turn.cancelled || !turn.settled || settledTurns.has(key)) return;
  const thread = useStore.getState().threads.find((entry) => entry.id === turn.threadId);
  if (!thread) return cancelTurn(turn);
  const messages = thread.messages.filter(
    (entry) => entry.role === "assistant" && entry.turnId === turn.turnId,
  );
  if (messages.length === 0 || messages.some((entry) => entry.streaming)) return;
  if (messages.some((entry) => entry.textTruncated)) return cancelTurn(turn);
  if (turn.settlementTimer !== undefined) window.clearTimeout(turn.settlementTimer);
  turn.messages = new Map(messages.map((entry) => [entry.id, visibleAssistantText(entry.text)]));
  rememberSettled(key);
  dispatch(turn, messageText(turn), true);
}

function applyLiveEvent(event: OrchestrationEvent, visibleThreadId: ThreadId | null): void {
  if (event.type === "thread.session-set") {
    if (event.payload.threadId !== visibleThreadId) return;
    const activeTurnId = event.payload.session.activeTurnId;
    if (event.payload.session.status === "running" && activeTurnId) {
      const enabled = stateAllowsReadback();
      if (!enabled) return;
      const epoch = event.payload.session.sessionEpoch;
      if (epoch === undefined) return;
      const key = turnKey(event.payload.threadId, epoch, activeTurnId);
      if (liveTurns.has(key)) return;
      for (const [existingKey, turn] of liveTurns) {
        if (turn.threadId === event.payload.threadId) {
          cancelTurn(turn);
          liveTurns.delete(existingKey);
        }
      }
      readbackErrors.delete(messageTurnKey(event.payload.threadId, activeTurnId));
      const turn: LiveTurn = {
        threadId: event.payload.threadId,
        turnId: activeTurnId,
        sessionEpoch: epoch,
        job: crypto.randomUUID(),
        revision: 0,
        messages: new Map(),
        mode: enabled.mode,
        settled: false,
        cancelled: false,
        sentText: "",
      };
      liveTurns.set(key, turn);
      void readbackCommand({
        type: "readback-begin",
        job: turn.job,
        threadId: turn.threadId,
        turnId: turn.turnId,
        sessionEpoch: turn.sessionEpoch,
      });
      pruneTurns();
    }
    return;
  }

  if (event.type !== "thread.message-sent" && event.type !== "thread.turn-settled") return;
  if (event.payload.threadId !== visibleThreadId) return;
  if (event.type === "thread.message-sent") {
    if (event.payload.role === "user") {
      for (const turn of liveTurns.values()) {
        if (turn.threadId === event.payload.threadId) cancelTurn(turn);
      }
      return;
    }
    if (event.payload.role !== "assistant" || !event.payload.turnId) return;
    const turn = [...liveTurns.values()].find(
      (candidate) =>
        candidate.threadId === event.payload.threadId &&
        candidate.turnId === event.payload.turnId &&
        !candidate.cancelled,
    );
    if (!turn || turn.cancelled) return;
    const message = useStore
      .getState()
      .threads.find((thread) => thread.id === turn.threadId)
      ?.messages.find((entry) => entry.id === event.payload.messageId);
    if (!message || message.role !== "assistant" || message.textTruncated) {
      cancelTurn(turn);
      return;
    }
    turn.messages.set(message.id, visibleAssistantText(message.text));
    if (turn.settled) {
      finalizeSettledTurn(turn);
    } else if (turn.mode === "full") {
      dispatch(turn, messageText(turn), false);
    }
    return;
  }

  if (event.type === "thread.turn-settled") {
    const key = turnKey(event.payload.threadId, event.payload.sessionEpoch, event.payload.turnId);
    const turn = liveTurns.get(key);
    if (!turn || settledTurns.has(key)) return;
    if (event.payload.outcome !== "completed") {
      cancelTurn(turn);
      return;
    }
    turn.settled = true;
    turn.settlementTimer = window.setTimeout(() => cancelTurn(turn), 2_000);
    finalizeSettledTurn(turn);
  }
}

export function setVoiceReadbackObserver(
  next: (events: ReadonlyArray<OrchestrationEvent>, threadId: ThreadId | null) => void,
): () => void {
  observer = next;
  return () => {
    if (observer === next) observer = null;
    for (const turn of liveTurns.values()) cancelTurn(turn);
    liveTurns.clear();
  };
}

export function publishVoiceReadbackEvents(
  events: ReadonlyArray<OrchestrationEvent>,
  visibleThreadId: ThreadId | null,
): void {
  if (!visibleThreadId || (typeof document !== "undefined" && !document.hasFocus())) {
    stopVoiceReadback();
    return;
  }
  observer?.(events, visibleThreadId);
}

export function observeVoiceReadbackEvents(
  events: ReadonlyArray<OrchestrationEvent>,
  visibleThreadId: ThreadId | null,
): void {
  for (const event of events) applyLiveEvent(event, visibleThreadId);
}

export function stopVoiceReadback(job?: string): void {
  if (job !== undefined) {
    const turn = [...liveTurns.values()].find((candidate) => candidate.job === job);
    if (turn) cancelTurn(turn);
    else void readbackCommand({ type: "readback-stop", job });
    return;
  }
  for (const turn of liveTurns.values()) cancelTurn(turn);
  const activeJob = (useVoiceStore.getState().state as VoiceState | null)?.readback?.job;
  if (activeJob && ![...liveTurns.values()].some((turn) => turn.job === activeJob)) {
    void readbackCommand({ type: "readback-stop", job: activeJob });
  }
}

export function pauseVoiceReadback(job: string, action: "pause" | "resume"): void {
  void readbackCommand({ type: action === "pause" ? "readback-pause" : "readback-resume", job });
}

export async function replayVoiceMessage(input: {
  threadId: ThreadId;
  messageId: string;
  turnId: string | null | undefined;
  text: string;
}): Promise<void> {
  const settings = stateAllowsReadback();
  if (!settings || settings.mode !== "full" || !input.turnId || !input.text.trim()) return;
  if (utf8Size(input.text) > MAX_READBACK_BYTES) return;
  const thread = useStore.getState().threads.find((entry) => entry.id === input.threadId);
  if (!thread) return;
  const job = crypto.randomUUID();
  void input.messageId;
  await readbackCommand({
    type: "readback",
    job,
    threadId: input.threadId,
    turnId: input.turnId,
    sessionEpoch: thread.session?.sessionEpoch ?? 0,
    revision: 1,
    text: input.text,
    final: true,
    replay: true,
  });
}
