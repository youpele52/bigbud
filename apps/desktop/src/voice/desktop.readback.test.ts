import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebContents } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDesktopReadback } from "./desktop.readback";
import { defaults, initialState, VoiceSettings } from "./preferences";
import { supportedVoiceRuntime } from "./pack.manifest";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "voice-boundary-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
function setup() {
  const state = initialState({ ...defaults, enabled: true });
  const settings = new VoiceSettings(root, "en-US");
  const service = createDesktopReadback({
    binary: "not-used",
    root: join(root, "models"),
    directory: root,
    state,
    settings,
    publish: vi.fn(),
    siblings: [join(root, "bigbud-beta", "voice")],
  });
  return { ...service, state };
}
const owner = { isFocused: () => true, isDestroyed: () => false } as WebContents;
const install = { type: "readback-pack-install", pack: "kokoro" } as const;
const valid = () => true;
it.runIf(!supportedVoiceRuntime)(
  "keeps hosts without a pinned runtime on system voices",
  async () => {
    const { playback, packs, handleReadback, state } = setup();
    expect(packs).toBeUndefined();
    expect(state.readback?.packs).toBeUndefined();
    await expect(handleReadback(owner, install, valid, valid, false)).rejects.toThrow(
      "unavailable",
    );
    await expect(
      handleReadback(
        owner,
        { type: "readback-configure", preferences: { voice: "neural:kokoro:0" } },
        valid,
        valid,
        false,
      ),
    ).rejects.toThrow("unavailable");
    playback.close();
  },
);
it.runIf(supportedVoiceRuntime)(
  "keeps downloads behind foreground main-window authorization and installation checks",
  async () => {
    const { playback, packs, handleReadback, state } = setup();
    expect(state.readback?.packs).toBeUndefined();
    await packs!.ready();
    expect(state.readback?.packs?.map((p) => p.id)).toEqual([
      "kokoro",
      "kitten",
      "kitten-micro",
      "kitten-mini",
      "kokoro-full",
      "pocket",
    ]);
    await expect(handleReadback(owner, install, valid, () => false, true)).rejects.toThrow(
      "unavailable",
    );
    await expect(
      handleReadback(
        owner,
        { type: "readback-configure", preferences: { voice: "neural:kokoro:0" } },
        valid,
        valid,
        false,
      ),
    ).rejects.toThrow("unavailable");
    expect(state.readback?.packDownload).toBeUndefined();
    packs!.close();
    playback.close();
  },
);

it.runIf(supportedVoiceRuntime)(
  "persists opt-out immediately during a pack mutation but refuses a voice swap",
  async () => {
    const { playback, packs, handleReadback, state } = setup();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const busy = packs!.rescan(() => pending);
    try {
      const send = (preferences: { enabled: boolean; acknowledged?: boolean; voice?: string }) =>
        handleReadback(owner, { type: "readback-configure", preferences }, valid, valid, false);
      await expect(send({ enabled: false, voice: "neural:kokoro:0" })).rejects.toThrow(
        "in progress",
      );
      await handleReadback(
        owner,
        { type: "readback-configure", preferences: { useChatModelFallback: false } },
        valid,
        valid,
        false,
      );
      expect(new VoiceSettings(root, "en-US").readback.useChatModelFallback).toBe(false);
      await send({ enabled: false, acknowledged: true });
      expect(state.readback?.enabled).toBe(false);
      expect(new VoiceSettings(root, "en-US").readback.enabled).toBe(false);
    } finally {
      release();
      await busy;
      packs!.close();
      playback.close();
    }
  },
);
