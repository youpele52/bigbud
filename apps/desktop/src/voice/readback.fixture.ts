import type { WebContents } from "electron";
import { vi, type Mock } from "vitest";
import { defaults, initialState, type VoiceSettings } from "./preferences";
import { defaultReadback } from "./preferences.readback";
import type { beginVoiceSummary } from "../backend/voiceSummary";
import { VoiceReadback } from "./readback";
import type { TtsPhraseInput, TtsWorker } from "./ttsWorker";

export const input = {
  type: "readback",
  backendId: "local",
  messageId: "m",
  sequence: 1,
  threadId: "a",
  turnId: "t",
  sessionEpoch: 1,
  revision: 1,
  job: "j",
  text: "Café.",
  final: false,
} as const;
type Fixture = {
  state: ReturnType<typeof initialState>;
  settings: VoiceSettings;
  controller: VoiceReadback;
  owner: WebContents;
  worker: { [K in "voices" | "phrase" | "stop" | "close"]: Mock<TtsWorker[K]> };
  begin: Mock<typeof beginVoiceSummary>;
  generate: Mock<(text: string, signal: AbortSignal) => Promise<string>>;
  send: (cmd: Parameters<VoiceReadback["command"]>[1]) => Promise<void>;
};

export function fixture(summary = false): Fixture {
  const state = initialState({ ...defaults, enabled: true, dictationEnabled: false });
  const settings = {
    readback: { ...defaultReadback, acknowledged: true, mode: summary ? "summary" : "full" },
    save: vi.fn(),
  } as unknown as VoiceSettings;
  const worker: Fixture["worker"] = {
    voices: vi.fn(async () => [{ id: "sys", name: "System", language: "en" }]),
    phrase: vi.fn(
      async (
        p: TtsPhraseInput,
      ): Promise<{ type: "spoken" | "waiting" | "done"; offset: number }> => ({
        type: "spoken",
        offset: Buffer.byteLength(p.text),
      }),
    ),
    stop: vi.fn(async () => {}),
    close: vi.fn<() => void>(),
  };
  const generate = vi.fn(async (_text: string, _signal: AbortSignal) => "A recap.");
  const owner = {
    getURL: () => "https://localhost/",
    isFocused: () => true,
    isDestroyed: () => false,
  } as WebContents;
  const begin = vi.fn<typeof beginVoiceSummary>(async () => ({
    generation: 0,
    binding: "test",
    ticket: "test",
  }));
  const controller = new VoiceReadback(state, settings, worker, vi.fn(), generate, begin);
  const send: Fixture["send"] = async (cmd) => {
    if (cmd.type === "readback" && !cmd.replay && cmd.revision === 1)
      await controller.command(owner, { ...cmd, type: "readback-begin" }, () => true, true);
    return controller.command(owner, cmd, () => true, true);
  };
  return { state, worker, settings, controller, owner, begin, generate, send };
}
export const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
