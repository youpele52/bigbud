import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebContents } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDesktopReadback } from "./desktop.readback";
import { defaults, initialState, VoiceSettings } from "./preferences";

// Simulates an OS/architecture without a pinned runtime on every CI host.
vi.mock("./pack.manifest", async (load) => ({
  ...(await load<typeof import("./pack.manifest")>()),
  supportedVoiceRuntime: false,
}));

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "voice-unsupported-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("tells the renderer when this platform has no text to speech runtime", async () => {
  const state = initialState({ ...defaults, enabled: true });
  const settings = new VoiceSettings(root, "en-US");
  const publish = vi.fn();
  const { playback, packs, handleReadback } = createDesktopReadback({
    binary: "not-used",
    root: join(root, "models"),
    directory: root,
    state,
    settings,
    publish,
    siblings: [],
  });
  expect(packs).toBeUndefined();
  expect(state.readback?.packsUnsupported).toBe(true);
  const owner = { isFocused: () => true, isDestroyed: () => false } as WebContents;
  await handleReadback(
    owner,
    { type: "readback-configure", preferences: { useChatModelFallback: false } },
    () => true,
    () => true,
    false,
  );
  // Preference updates merge into the same view and keep the flag.
  expect(state.readback?.useChatModelFallback).toBe(false);
  expect(state.readback?.packsUnsupported).toBe(true);
  playback.close();
});
