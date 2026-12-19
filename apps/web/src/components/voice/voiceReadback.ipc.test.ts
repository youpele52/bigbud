import { TurnId } from "@bigbud/contracts";
import type { ReadbackCommand } from "@bigbud/contracts/voice";
import { afterEach, expect, it, vi } from "vitest";
import { useStore } from "~/stores/main";
import { makeState, makeThread } from "~/stores/main/main.store.test.helpers";
import { useVoiceStore } from "~/stores/voice/voice.store";
import { observeVoiceReadbackEvents, setVoiceReadbackObserver } from "./voiceReadback";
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
    owner: unknown;
    generate: ReturnType<typeof vi.fn>;
    worker: { phrase: { mock: { calls: [{ text: string }][] } } };
  };
  tick(): Promise<void>;
}
const terminal = vi.hoisted(() => vi.fn());
vi.mock("~/rpc/nativeApi", () => ({
  readNativeApi: () => ({ terminal: { onEvent: terminal, subscribeSession: terminal } }),
}));
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["codex", "claudeAgent", "copilot", "opencodeV2"])(
  "passes only finalized visible %s assistant data through desktop IPC",
  async (provider) => {
    const { fixture, tick } = await vi.importActual<DesktopFixture>(
      "../../../../desktop/src/voice/readback.fixture.ts",
    );
    const { controller, owner, generate, worker } = fixture(true);
    const command = vi.fn((input: ReadbackCommand) =>
      controller.command(owner, structuredClone(input), () => true, true),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("document", { hasFocus: () => true, hidden: false });
    vi.stubGlobal("window", {
      desktopBridge: { voice: { command }, terminal: { onEvent: terminal } },
      setTimeout,
      clearTimeout,
    });
    setTurn(TurnId.make(`ipc-${provider}`));
    useStore.setState(makeState(makeThread({ id: threadId })));
    useVoiceStore.setState({ state: voiceState("summary"), available: true, error: null });
    dispose = setVoiceReadbackObserver(observeVoiceReadbackEvents);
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
    expect(generate.mock.calls.map(([text]) => text)).toEqual(["Done."]);
    expect(worker.phrase.mock.calls.map(([input]) => input.text)).toEqual(["A recap."]);
    expect(terminal).not.toHaveBeenCalled();
  },
);
