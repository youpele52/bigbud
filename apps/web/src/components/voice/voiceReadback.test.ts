import { MessageId, ThreadId, TurnId } from "@bigbud/contracts";
import type { ReadbackCommand, VoiceState } from "@bigbud/contracts/voice";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "~/stores/main";
import { useVoiceStore } from "~/stores/voice/voice.store";
import { makeEvent, makeState, makeThread } from "~/stores/main/main.store.test.helpers";
import {
  observeVoiceReadbackEvents,
  publishVoiceReadbackEvents,
  replayVoiceMessage,
  setVoiceReadbackObserver,
} from "./voiceReadback";

const threadId = ThreadId.makeUnsafe("voice-thread");
let turnId = TurnId.makeUnsafe("voice-turn-0");
let clearObserver: (() => void) | undefined;
let turnSequence = 0;
const timestamp = "2026-12-14T00:00:00.000Z";
const command = vi.fn(async (_command: ReadbackCommand) => undefined);
const contentCommands = () =>
  command.mock.calls.filter(
    (call): call is [Extract<ReadbackCommand, { type: "readback" }>] => call[0].type === "readback",
  );
const beginCommands = () => command.mock.calls.filter(([entry]) => entry.type === "readback-begin");
const documentHasFocus = vi.fn(() => true);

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

function sessionEvent(status: "running" | "ready", activeTurnId: TurnId | null) {
  const event = makeEvent("thread.session-set", {
    threadId,
    session: {
      threadId,
      status,
      providerName: "codex",
      runtimeMode: "full-access",
      activeTurnId,
      sessionEpoch: 4,
      updatedAt: timestamp,
      reason: null,
      lastError: null,
    },
  });
  useStore.getState().applyOrchestrationEvent(event);
  publishVoiceReadbackEvents([event], threadId);
}

function messageEvent(input: { text: string; streaming: boolean }) {
  const event = makeEvent("thread.message-sent", {
    threadId,
    messageId: MessageId.makeUnsafe(`${turnId}-assistant-message`),
    role: "assistant",
    text: input.text,
    turnId,
    streaming: input.streaming,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  useStore.getState().applyOrchestrationEvent(event);
  publishVoiceReadbackEvents([event], threadId);
}

function settlement(outcome: "completed" | "failed" = "completed") {
  const event = makeEvent("thread.turn-settled", {
    threadId,
    turnId,
    sessionEpoch: 4,
    outcome,
    completedAt: timestamp,
  });
  useStore.getState().applyOrchestrationEvent(event);
  publishVoiceReadbackEvents([event], threadId);
}

describe("web voice live readback", () => {
  beforeEach(() => {
    clearObserver?.();
    vi.clearAllMocks();
    turnId = TurnId.makeUnsafe(`voice-turn-${++turnSequence}`);
    documentHasFocus.mockReturnValue(true);
    vi.stubGlobal("document", { hasFocus: documentHasFocus, hidden: false });
    vi.stubGlobal("window", {
      desktopBridge: { voice: { command } },
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });
    useStore.setState(makeState(makeThread({ id: threadId })));
    useVoiceStore.setState({ state: voiceState("full"), available: true, error: null });
    clearObserver = setVoiceReadbackObserver(observeVoiceReadbackEvents);
  });

  it("streams only a live observed turn and marks final only after completed settlement", () => {
    sessionEvent("running", turnId);
    sessionEvent("running", turnId);
    messageEvent({ text: "hello", streaming: true });
    expect(beginCommands()).toHaveLength(1);
    expect(contentCommands()).toHaveLength(1);
    expect(command.mock.calls.map(([entry]) => entry.type)).toEqual(["readback-begin", "readback"]);
    expect(contentCommands()[0]?.[0]).toMatchObject({
      type: "readback",
      text: "hello",
      final: false,
      revision: 1,
      mode: "full",
    });

    messageEvent({ text: "hello world", streaming: false });
    settlement();
    const finals = contentCommands().filter(([entry]) => entry.type === "readback" && entry.final);
    expect(finals).toHaveLength(1);
    expect(finals[0]?.[0]).toMatchObject({
      text: "hello world",
      final: true,
      revision: 3,
      mode: "full",
    });
  });

  it("sends one summary request only after completion, even if ready arrives first", () => {
    useVoiceStore.setState({ state: voiceState("summary") });
    sessionEvent("running", turnId);
    messageEvent({ text: "complete answer", streaming: false });
    expect(beginCommands()).toHaveLength(1);
    expect(contentCommands()).toHaveLength(0);

    sessionEvent("ready", null);
    settlement();
    settlement();
    expect(contentCommands()).toHaveLength(1);
    expect(contentCommands()[0]?.[0]).toMatchObject({
      type: "readback",
      text: "complete answer",
      final: true,
      revision: 1,
      mode: "summary",
    });
  });

  it("waits for finalized visible messages when settlement is delivered first", () => {
    useVoiceStore.setState({ state: voiceState("summary") });
    sessionEvent("running", turnId);
    settlement();
    expect(beginCommands()).toHaveLength(1);
    expect(contentCommands()).toHaveLength(0);
    messageEvent({ text: "late finalized answer", streaming: false });
    expect(contentCommands()).toHaveLength(1);
    expect(contentCommands()[0]?.[0]).toMatchObject({
      text: "late finalized answer",
      final: true,
      mode: "summary",
    });
  });

  it("applies a full-to-summary mode switch only to the next turn", () => {
    sessionEvent("running", turnId);
    useVoiceStore.setState({ state: voiceState("summary") });
    messageEvent({ text: "current full reply", streaming: true });
    expect(contentCommands()).toHaveLength(1);
    expect(contentCommands()[0]?.[0]).toMatchObject({ text: "current full reply", mode: "full" });
    messageEvent({ text: "current full reply", streaming: false });
    settlement();
    expect(contentCommands().at(-1)?.[0]).toMatchObject({
      text: "current full reply",
      final: true,
      mode: "full",
    });

    turnId = TurnId.makeUnsafe(`voice-turn-${++turnSequence}-summary`);
    sessionEvent("running", turnId);
    messageEvent({ text: "next summary reply", streaming: false });
    expect(beginCommands()).toHaveLength(2);
    expect(contentCommands()).toHaveLength(2);
    settlement();
    expect(contentCommands()).toHaveLength(3);
    expect(contentCommands().at(-1)?.[0]).toMatchObject({
      text: "next summary reply",
      final: true,
      mode: "summary",
    });
  });

  it("applies a summary-to-full mode switch only to the next turn", () => {
    useVoiceStore.setState({ state: voiceState("summary") });
    sessionEvent("running", turnId);
    messageEvent({ text: "current summary reply", streaming: false });
    useVoiceStore.setState({ state: voiceState("full") });
    expect(beginCommands()).toHaveLength(1);
    expect(contentCommands()).toHaveLength(0);
    settlement();
    expect(contentCommands()).toHaveLength(1);
    expect(contentCommands()[0]?.[0]).toMatchObject({
      text: "current summary reply",
      final: true,
      mode: "summary",
    });

    turnId = TurnId.makeUnsafe(`voice-turn-${++turnSequence}-full`);
    sessionEvent("running", turnId);
    messageEvent({ text: "next full reply", streaming: true });
    expect(beginCommands()).toHaveLength(2);
    expect(contentCommands()).toHaveLength(2);
    expect(contentCommands().at(-1)?.[0]).toMatchObject({
      text: "next full reply",
      final: false,
      mode: "full",
    });
  });

  it("does not speak recovered history or a failed turn", () => {
    sessionEvent("running", turnId);
    const message = makeEvent("thread.message-sent", {
      threadId,
      messageId: MessageId.makeUnsafe(`${turnId}-assistant-message`),
      role: "assistant",
      text: "history",
      turnId,
      streaming: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    useStore.getState().applyOrchestrationEvent(message);
    settlement("failed");
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ type: "readback-stop" }));
    expect(command.mock.calls.some(([entry]) => entry.type === "readback")).toBe(false);
  });

  it("does not begin a live turn for message replay", async () => {
    await replayVoiceMessage({
      threadId,
      messageId: "replay-message",
      turnId,
      text: "replayed answer",
    });
    expect(beginCommands()).toHaveLength(0);
    expect(contentCommands()).toHaveLength(1);
    expect(contentCommands()[0]?.[0]).toMatchObject({ type: "readback", replay: true });
    expect(contentCommands()[0]?.[0]).not.toHaveProperty("mode");
  });

  it("does not publish when the document is not focused", () => {
    sessionEvent("running", turnId);
    documentHasFocus.mockReturnValue(false);
    messageEvent({ text: "background answer", streaming: true });
    expect(command.mock.calls.some(([entry]) => entry.type === "readback")).toBe(false);
  });
});
