import { MessageId, ThreadId, TurnId } from "@bigbud/contracts";
import type { VoiceState } from "@bigbud/contracts/voice";
import { useStore } from "~/stores/main";
import { makeEvent } from "~/stores/main/main.store.test.helpers";
import { publishVoiceReadbackEvents } from "./voiceReadback";
const threadId = ThreadId.make("voice-thread");
let turnId = TurnId.make("voice-turn-0");
let sequence = 0;
const timestamp = "2026-12-14T00:00:00.000Z";
function voiceState(mode: "full" | "summary"): VoiceState {
  return {
    preferences: { enabled: true, paused: false } as VoiceState["preferences"],
    readback: {
      enabled: true,
      acknowledged: true,
      mode,
      voices: [],
      status: "idle",
    },
    status: "idle",
  } as unknown as VoiceState;
}

function sessionEvent(
  status: "running" | "ready",
  activeTurnId: TurnId | null,
  providerName = "codex",
) {
  const event = makeEvent(
    "thread.session-set",
    {
      threadId,
      session: {
        threadId,
        status,
        providerName,
        runtimeMode: "full-access",
        activeTurnId,
        sessionEpoch: 4,
        updatedAt: timestamp,
        reason: null,
        lastError: null,
      },
    },
    { sequence: ++sequence },
  );
  useStore.getState().applyOrchestrationEvent(event);
  publishVoiceReadbackEvents([event], threadId);
}

function messageEvent(input: {
  text: string;
  streaming: boolean;
  replace?: boolean;
  id?: string;
  role?: "assistant" | "system" | "user";
}) {
  const event = makeEvent(
    "thread.message-sent",
    {
      threadId,
      messageId: MessageId.make(input.id ?? `${turnId}-assistant-message`),
      role: input.role ?? "assistant",
      replace: input.replace ?? false,
      text: input.text,
      turnId,
      streaming: input.streaming,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    { sequence: ++sequence },
  );
  useStore.getState().applyOrchestrationEvent(event);
  publishVoiceReadbackEvents([event], threadId);
}

function settlement(outcome: "completed" | "failed" = "completed") {
  const event = makeEvent(
    "thread.turn-settled",
    {
      threadId,
      turnId,
      sessionEpoch: 4,
      outcome,
      completedAt: timestamp,
    },
    { sequence: ++sequence },
  );
  useStore.getState().applyOrchestrationEvent(event);
  publishVoiceReadbackEvents([event], threadId);
}

export function setTurn(id: TurnId) {
  turnId = id;
}
export {
  threadId,
  turnId,
  sequence,
  timestamp,
  voiceState,
  sessionEvent,
  messageEvent,
  settlement,
};
