import {
  threadId,
  turnId,
  sequence,
  timestamp,
  voiceState,
  sessionEvent,
  messageEvent,
  settlement,
  setTurn,
} from "./voiceReadback.fixture";
import { MessageId, TurnId } from "@bigbud/contracts";
import type { GetMessageTextChunkInput } from "@bigbud/contracts/orchestration/orchestration.detail.paging.ts";
import type { ReadbackCommand } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "~/stores/main";
import { useVoiceStore } from "~/stores/voice/voice.store";
import { makeEvent, makeState, makeThread } from "~/stores/main/main.store.test.helpers";
import {
  observeVoiceReadbackEvents,
  replayVoiceMessage,
  setVoiceReadbackObserver,
  stopVoiceReadback,
} from "./voiceReadback";

const chunk = vi.hoisted(() => vi.fn<(input: GetMessageTextChunkInput) => Promise<unknown>>());
vi.mock("~/rpc/nativeApi", () => ({
  readNativeApi: () => ({ orchestration: { getMessageTextChunk: chunk } }),
}));
let clearObserver: (() => void) | undefined;
let turnSequence = 0;
const command = vi.fn(async (_command: ReadbackCommand) => undefined);
const contentCommands = () =>
  command.mock.calls.filter(
    (call): call is [Extract<ReadbackCommand, { type: "readback" }>] => call[0].type === "readback",
  );
const beginCommands = () => command.mock.calls.filter(([entry]) => entry.type === "readback-begin");
const documentHasFocus = vi.fn(() => true);

describe("web voice live readback", () => {
  afterEach(() => {
    clearObserver?.();
    clearObserver = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    clearObserver?.();
    vi.clearAllMocks();
    setTurn(TurnId.make(`voice-turn-${++turnSequence}`));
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
    vi.advanceTimersByTime(2000);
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
    vi.advanceTimersByTime(2000);
    expect(contentCommands()).toHaveLength(1);
    expect(contentCommands()[0]?.[0]).toMatchObject({
      type: "readback",
      text: "complete answer",
      final: true,
      revision: 1,
      mode: "summary",
    });
  });

  it("never forwards a short truncated preview as a complete summary source", () => {
    useVoiceStore.setState({ state: voiceState("summary") });
    sessionEvent("running", turnId);
    messageEvent({ text: "Preview", streaming: false });
    settlement();
    useStore.setState(({ threads }) => ({
      threads: threads.map((thread) => ({
        ...thread,
        messages: thread.messages.map((message) => ({
          ...message,
          textTruncated: true,
          textLength: 90000,
        })),
      })),
    }));
    vi.advanceTimersByTime(2000);
    expect(contentCommands().map(([cmd]) => cmd.text)).toEqual([""]);
    expect(contentCommands()[0]?.[0].summaryOverflow).toBe(true);
  });

  it("waits for finalized visible messages when settlement is delivered first", () => {
    useVoiceStore.setState({ state: voiceState("summary") });
    sessionEvent("running", turnId);
    settlement();
    expect(beginCommands()).toHaveLength(1);
    expect(contentCommands()).toHaveLength(0);
    messageEvent({ text: "late finalized answer", streaming: false });
    vi.advanceTimersByTime(2000);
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
    vi.advanceTimersByTime(2000);
    expect(contentCommands().at(-1)?.[0]).toMatchObject({
      text: "current full reply",
      final: true,
      mode: "full",
    });

    setTurn(TurnId.make(`voice-turn-${++turnSequence}-summary`));
    sessionEvent("running", turnId);
    messageEvent({ text: "next summary reply", streaming: false });
    expect(beginCommands()).toHaveLength(2);
    expect(contentCommands()).toHaveLength(2);
    settlement();
    vi.advanceTimersByTime(2000);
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
    vi.advanceTimersByTime(2000);
    expect(contentCommands()).toHaveLength(1);
    expect(contentCommands()[0]?.[0]).toMatchObject({
      text: "current summary reply",
      final: true,
      mode: "summary",
    });

    setTurn(TurnId.make(`voice-turn-${++turnSequence}-full`));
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
      messageId: MessageId.make(`${turnId}-assistant-message`),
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
    messageEvent({ text: "replayed answer", streaming: false, id: "replay-message" });
    await replayVoiceMessage({
      threadId,
      messageId: "replay-message",
      turnId,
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

  it("does not adopt a turn already running on hydration or regain focus", () => {
    clearObserver?.();
    sessionEvent("running", turnId);
    clearObserver = setVoiceReadbackObserver(observeVoiceReadbackEvents);
    sessionEvent("running", turnId);
    messageEvent({ text: "previous", streaming: true });
    setTurn(TurnId.make(`background-${turnSequence}`));
    documentHasFocus.mockReturnValue(false);
    sessionEvent("running", turnId);
    documentHasFocus.mockReturnValue(true);
    sessionEvent("running", turnId);
    messageEvent({ text: "background", streaming: true });
    expect(beginCommands()).toHaveLength(0);
  });

  it("rejects iframe ownership", () => {
    Object.assign(window, { top: {} });
    sessionEvent("running", turnId);
    expect(beginCommands()).toHaveLength(0);
  });

  it("keeps first appearance order, handles empty completion and fences spoken edits", () => {
    sessionEvent("running", turnId);
    messageEvent({ text: "🐾 one", streaming: true, id: "a" });
    const first = contentCommands()[0]![0];
    expect(first).toMatchObject({ backendId: "local", messageId: "a", sequence, sessionEpoch: 4 });
    const state = voiceState("full");
    useVoiceStore.setState({
      state: { ...state, readback: { ...state.readback!, job: first.job, spokenBytes: 4 } },
    });
    messageEvent({ text: "two", streaming: false, id: "b" });
    messageEvent({ text: "🐾 fixed", streaming: true, replace: true, id: "a" });
    messageEvent({ text: "", streaming: false, id: "a" });
    expect(contentCommands().at(-1)?.[0].text).toBe("🐾 fixed\n\ntwo");
    messageEvent({ text: "changed", streaming: false, replace: true, id: "a" });
    expect(command).toHaveBeenLastCalledWith({ type: "readback-stop", job: first.job });
    settlement();
    vi.advanceTimersByTime(2000);
    expect(contentCommands()).toHaveLength(3);
  });

  it("hides incomplete automation requests and flushes once without punctuation", () => {
    sessionEvent("running", turnId);
    messageEvent({ text: "Hello<auto", streaming: true });
    messageEvent({ text: "mation_request>private", streaming: true });
    messageEvent({ text: "</automation_request> friend", streaming: true });
    messageEvent({ text: "", streaming: false });
    settlement();
    settlement();
    vi.advanceTimersByTime(2000);
    expect(contentCommands().map(([entry]) => entry.text)).toEqual([
      "Hello",
      "Hello friend",
      "Hello friend",
    ]);
  });

  it("pages from zero, checks the sent prefix, and waits for spoken capacity", async () => {
    const text = "🐾".repeat(18000);
    chunk.mockImplementation(async ({ threadId, messageId, offset, limit }) => {
      const end = Math.min(offset + limit!, 18000);
      return {
        threadId,
        messageId,
        offset,
        text: text.slice(offset * 2, end * 2),
        textLength: 18000,
        nextOffset: end === 18000 ? null : end,
      };
    });
    sessionEvent("running", turnId);
    messageEvent({ text: "🐾", streaming: true });
    messageEvent({ text, streaming: false });
    expect(chunk).not.toHaveBeenCalled();
    settlement();
    vi.advanceTimersByTime(2000);
    await vi.waitFor(() => expect(chunk).toHaveBeenCalledTimes(3));
    expect(chunk.mock.calls.map(([input]) => input.offset)).toEqual([0, 8192, 16384]);
    expect(contentCommands().map(([entry]) => entry.sourceOffset)).toEqual([0, 4, 32768]);
    const state = voiceState("full");
    const job = contentCommands()[0]![0].job;
    useVoiceStore.setState({
      state: { ...state, readback: { ...state.readback!, job, spokenBytes: 32768 } },
    });
    await vi.waitFor(() => expect(contentCommands().at(-1)?.[0].final).toBe(true));
    expect(
      contentCommands()
        .map(([entry]) => entry.text)
        .join(""),
    ).toBe(text);
  });

  it("rejects an inconsistent replay page without speaking a truncated preview", async () => {
    messageEvent({ text: "a".repeat(300000), streaming: false, id: "large" });
    chunk.mockImplementationOnce(async (input) => ({
      ...input,
      offset: 1,
      text: "a",
      nextOffset: 2,
      textLength: 300000,
    }));
    await replayVoiceMessage({ threadId, messageId: "large", turnId });
    expect(chunk).toHaveBeenCalledOnce();
    expect(contentCommands()).toHaveLength(0);
    expect(useVoiceStore.getState().error).toMatch(/verify/);
  });

  it("includes a second assistant message delivered after settlement exactly once", () => {
    useVoiceStore.setState({ state: voiceState("summary") });
    sessionEvent("running", turnId);
    messageEvent({ text: "First.", streaming: false, id: "a" });
    settlement();
    vi.advanceTimersByTime(1700);
    expect(contentCommands()).toHaveLength(0);
    messageEvent({ text: "Second.", streaming: false, id: "b" });
    settlement();
    vi.advanceTimersByTime(300);
    expect(contentCommands().map(([entry]) => entry.text)).toEqual(["First.\n\nSecond."]);
  });
  it.each([false, true])(
    "retires a pending replay on mode switch even if switched back: %s",
    async (back) => {
      messageEvent({ text: "a".repeat(70000), streaming: false, id: "large" });
      chunk.mockImplementationOnce(async (input) => ({
        ...input,
        text: "a".repeat(8192),
        nextOffset: 8192,
        textLength: 70000,
      }));
      const pending = replayVoiceMessage({ threadId, messageId: "large", turnId });
      useVoiceStore.setState({ state: voiceState("summary") });
      if (back) useVoiceStore.setState({ state: voiceState("full") });
      await pending;
      expect(chunk).toHaveBeenCalledOnce();
      expect(contentCommands()).toHaveLength(0);
      expect(command).toHaveBeenCalledWith(expect.objectContaining({ type: "readback-stop" }));
    },
  );
  it("does not resume after Stop while awaiting the first page", async () => {
    messageEvent({ text: "a".repeat(70000), streaming: false, id: "large" });
    chunk.mockImplementationOnce(async (input) => ({
      ...input,
      text: "a".repeat(8192),
      nextOffset: 8192,
      textLength: 70000,
    }));
    const pending = replayVoiceMessage({ threadId, messageId: "large", turnId });
    stopVoiceReadback();
    await pending;
    expect(chunk).toHaveBeenCalledOnce();
    expect(contentCommands()).toHaveLength(0);
  });
});
