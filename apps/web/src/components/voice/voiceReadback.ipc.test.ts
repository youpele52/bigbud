import { TurnId } from "@bigbud/contracts";
import type { ReadbackCommand, VoiceState } from "@bigbud/contracts/voice";
import { afterEach, expect, it, vi } from "vitest";
import { useStore } from "~/stores/main";
import { makeState, makeThread } from "~/stores/main/main.store.test.helpers";
import { useVoiceStore } from "~/stores/voice/voice.store";
import {
  observeVoiceReadbackEvents,
  replayVoiceMessage,
  setVoiceReadbackObserver,
  stopVoiceReadback,
} from "./voiceReadback";
import {
  messageEvent,
  sessionEvent,
  setTurn,
  settlement,
  threadId,
  turnId,
  voiceState,
} from "./voiceReadback.fixture";

// Keep the desktop project outside the web composite TS build. Exercise the
// real main-process command handler, not the fixture's auto-registration helper.
interface DesktopFixture {
  fixture(summary: boolean): {
    controller: {
      command(
        owner: unknown,
        input: ReadbackCommand,
        valid: () => boolean,
        main: boolean,
      ): Promise<void>;
    };
    state: VoiceState;
    owner: unknown;
    generate: ReturnType<typeof vi.fn>;
    worker: { phrase: { mock: { calls: [{ text: string; offset: number }][] } } };
  };
  tick(): Promise<void>;
}
const chunk = vi.hoisted(() => vi.fn());
const terminal = vi.hoisted(() => vi.fn());
vi.mock("~/rpc/nativeApi", () => ({
  readNativeApi: () => ({
    orchestration: { getMessageTextChunk: chunk },
    terminal: { onEvent: terminal, subscribeSession: terminal },
  }),
}));
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setupIpc(id: string) {
  const { fixture, tick } = await vi.importActual<DesktopFixture>(
    "../../../../desktop/src/voice/readback.fixture.ts",
  );
  const { controller, owner, state, worker, generate } = fixture(true);
  const command = vi.fn(async (cmd: ReadbackCommand) => {
    await controller.command(owner, structuredClone(cmd), () => true, true);
    await tick();
    useVoiceStore.setState({ state: structuredClone(state) });
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("document", { hasFocus: () => true, hidden: false });
  vi.stubGlobal("window", {
    desktopBridge: { voice: { command }, terminal: { onEvent: terminal } },
    setTimeout,
    clearTimeout,
  });
  setTurn(TurnId.make(`ipc-${id}`));
  useStore.setState(makeState(makeThread({ id: threadId })));
  useVoiceStore.setState({ state: voiceState("summary"), available: true, error: null });
  dispose = setVoiceReadbackObserver(observeVoiceReadbackEvents);
  return { command, state, worker, generate, tick };
}

it.each(["codex", "claudeAgent", "copilot", "opencodeV2"])(
  "passes only finalized visible %s assistant data through desktop IPC",
  async (provider) => {
    const { command, generate, worker, tick } = await setupIpc(provider);
    sessionEvent("running", turnId, provider);
    messageEvent({ role: "system", id: "tool", text: "terminal output", streaming: false });
    messageEvent({
      id: "reply",
      text: "Done.<automation_request>hidden</automation_request>",
      streaming: false,
    });
    await tick();
    expect(generate).not.toHaveBeenCalled();
    settlement();
    settlement();
    vi.advanceTimersByTime(2000);
    await tick();
    expect(command.mock.calls.map(([cmd]) => cmd.type)).toEqual(["readback-begin", "readback"]);
    expect(generate).not.toHaveBeenCalled();
    expect(worker.phrase.mock.calls.map(([input]) => input.text)).toEqual(["Done."]);
    setTurn(TurnId.make(`ipc-long-${provider}`));
    sessionEvent("running", turnId, provider);
    const long = "word ".repeat(51);
    messageEvent({
      id: "long-reply",
      text: `${long}<automation_request>hidden</automation_request>`,
      streaming: false,
    });
    settlement();
    vi.advanceTimersByTime(2000);
    await tick();
    expect(generate.mock.calls.map(([text]) => text)).toEqual([long]);
    expect(worker.phrase.mock.calls.map(([input]) => input.text)).toEqual(["Done.", "A recap."]);
    expect(terminal).not.toHaveBeenCalled();
  },
);

it.each(["oversized", "truncated", "cancelled", "changed"])(
  "requires explicit recovery before paging a %s summary",
  async (kind) => {
    const { state, worker, generate, tick } = await setupIpc(kind);
    const text = "word. ".repeat(12000);
    const messageId = "large";
    chunk.mockReset().mockImplementation(async ({ offset, limit }) => {
      const end = Math.min(offset + limit, text.length);
      return {
        threadId,
        messageId,
        offset,
        text: text.slice(offset, end),
        textLength: text.length,
        nextOffset: end < text.length ? end : null,
      };
    });
    sessionEvent("running", turnId);
    messageEvent({
      id: messageId,
      text: kind === "oversized" ? text : text.slice(0, 6),
      streaming: false,
    });
    settlement();
    if (kind !== "oversized")
      useStore.setState(({ threads }) => ({
        threads: threads.map((thread) => ({
          ...thread,
          messages: thread.messages.map((message) => ({
            ...message,
            textTruncated: true,
            textLength: text.length,
          })),
        })),
      }));
    vi.advanceTimersByTime(2000);
    await tick();
    await tick();
    expect(chunk).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(worker.phrase.mock.calls).toHaveLength(0);
    expect(state.readback).toMatchObject({
      status: "idle",
      replayMessageId: messageId,
      error: expect.stringMatching(/too long/),
    });
    const replay = replayVoiceMessage({ threadId, turnId, messageId });
    if (kind === "cancelled") stopVoiceReadback();
    if (kind === "changed") messageEvent({ id: "late", text: "Late reply", streaming: false });
    await replay;
    await tick();
    expect(generate).not.toHaveBeenCalled();
    expect(state.readback?.status).toBe("idle");
    if (kind === "cancelled" || kind === "changed") {
      expect(chunk).toHaveBeenCalledOnce();
      expect(worker.phrase.mock.calls).toHaveLength(0);
    } else {
      expect(chunk).toHaveBeenCalledTimes(9);
      expect(
        worker.phrase.mock.calls.map(([phrase]) => phrase.text.slice(phrase.offset)).join(""),
      ).toBe(text);
    }
  },
);
