import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { describe, it, expect, vi } from "vitest";
import { defaults, initialState } from "./preferences";
import type { VoiceWorker } from "./worker";
import { VoiceSessions } from "./session";
vi.mock("electron", () => ({
  systemPreferences: { getMediaAccessStatus: () => "granted" },
  BrowserWindow: { getFocusedWindow: () => null },
  Notification: { isSupported: () => false },
}));
function fixture(silence?: () => Promise<void>, packages?: import("./packages").VoicePackages) {
  const state = initialState({ ...defaults, enabled: true, model: "whisper" });
  state.models = ["speech-detector", "whisper"].map((id) => ({
    id,
    name: id,
    bytes: 5,
    languages: ["en"],
    live: false,
    installed: true,
    external: false,
    license: "MIT",
    repository: "",
  }));
  const worker = { send: vi.fn(async () => {}), close: vi.fn() };
  const sessions = new VoiceSessions(
    state,
    worker as unknown as VoiceWorker,
    "",
    vi.fn(),
    vi.fn(),
    vi.fn(),
    undefined,
    silence,
    packages,
  );
  const deliver = vi.fn();
  const owner = Object.assign(new EventEmitter(), {
    send: deliver,
    isDestroyed: () => false,
  }) as unknown as WebContents;
  return { state, sessions, worker, owner, deliver };
}
describe("voice sessions", () => {
  it("pins runtime commands to the package worker and never falls back to the default worker", async () => {
    const decoder = { send: vi.fn(async () => {}) };
    const packages = { prepare: vi.fn(async () => decoder), stop: vi.fn(async () => {}) };
    const { state, sessions, owner, worker } = fixture(
      undefined,
      packages as unknown as import("./packages").VoicePackages,
    );
    state.models[1]!.runtimeRequired = true;
    await expect(sessions.start(owner, "blocked")).rejects.toThrow("runtime");
    state.runtime = { installed: true, bytes: 123, version: "2.0.4" };
    await sessions.start(owner, "record", false, true, {
      token: "hold",
      hold: true,
      valid: () => true,
      confirm: (fn) => fn(),
    });
    sessions.handle({ type: "hold-challenge", id: "record", challenge: 1, holdId: "hold" });
    sessions.stop();
    expect(decoder.send.mock.calls).toEqual([
      [expect.objectContaining({ type: "start" }), expect.any(Function)],
      [expect.objectContaining({ type: "hold-renew" }), expect.any(Function)],
      [expect.objectContaining({ type: "stop" })],
    ]);
    sessions.handle({ type: "final", id: "record", text: "words" });
    expect(packages.stop).toHaveBeenCalledOnce();
    expect(worker.send).not.toHaveBeenCalled();
  });
  it("cancels a pending package launch on key release before starting capture", async () => {
    let release!: () => void;
    const decoder = { send: vi.fn() };
    const packages = {
      prepare: vi.fn(
        () =>
          new Promise((resolve) => {
            release = () => resolve(decoder);
          }),
      ),
      stop: vi.fn(async () => {}),
    };
    const { state, sessions, owner, worker } = fixture(
      undefined,
      packages as unknown as import("./packages").VoicePackages,
    );
    state.models[1]!.runtimeRequired = true;
    state.runtime = { installed: true, bytes: 123, version: "2.0.4" };
    const start = sessions.start(owner, "record", false, true, {
      token: "hold",
      hold: true,
      valid: () => true,
      confirm: vi.fn(),
    });
    sessions.endGesture("hold", false);
    release();
    await start;
    expect(decoder.send).not.toHaveBeenCalled();
    expect(worker.send).not.toHaveBeenCalled();
    expect(state.status).toBe("idle");
  });
  it("rejects dictation when only readback is enabled", async () => {
    const { sessions, state, owner, worker } = fixture();
    state.preferences.dictationEnabled = false;
    await expect(sessions.start(owner, "one")).rejects.toThrow("dictation");
    expect(worker.send).not.toHaveBeenCalled();
  });
  it("does not open the microphone if playback shutdown fails", async () => {
    const { sessions, state, owner, worker } = fixture(async () => {
      throw new Error("still playing");
    });
    await expect(sessions.start(owner, "one")).rejects.toThrow("still playing");
    expect(state.status).toBe("idle");
    expect(worker.send).not.toHaveBeenCalled();
  });
  it("honors a release while waiting for silence", async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { sessions, owner, worker } = fixture(() => barrier);
    const start = sessions.start(owner, "one", false, false, {
      token: "k",
      hold: true,
      valid: () => true,
      confirm: vi.fn(),
    });
    sessions.endGesture("k", false);
    release();
    await start;
    expect(worker.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "start" }),
      expect.anything(),
    );
  });
  it("requires a fresh physical confirmation per hold challenge and stops only the right hold", async () => {
    const { sessions, state, owner, worker } = fixture();
    let answer: (() => void) | undefined;
    await sessions.start(owner, "one", false, false, {
      token: "token",
      hold: true,
      valid: () => true,
      confirm: (callback) => {
        answer = callback;
      },
    });
    expect(worker.send).toHaveBeenCalledWith(
      expect.objectContaining({ holdId: "token" }),
      expect.any(Function),
    );
    const event = { type: "hold-challenge", id: "one", holdId: "token", challenge: 1 };
    sessions.handle({ ...event, holdId: "stale" });
    expect(answer).toBeUndefined();
    sessions.handle(event);
    expect(worker.send).toHaveBeenCalledOnce();
    answer?.();
    expect(worker.send).toHaveBeenLastCalledWith(
      { ...event, type: "hold-renew" },
      expect.any(Function),
    );
    sessions.endGesture("stale", false);
    expect(state.status).toBe("starting");
    sessions.endGesture("token", false);
    expect(state.status).toBe("finalizing");
    answer?.();
    expect(worker.send).toHaveBeenLastCalledWith({ type: "stop", id: "one", holdId: "token" });
    sessions.cancel();
  });
  it("does not start capture during a model installation preflight", async () => {
    const { state, sessions, owner, worker } = fixture();
    state.download = { model: "whisper", received: 0, total: 5, stage: "downloading" };
    await expect(sessions.start(owner, "one")).rejects.toThrow("voice download");
    expect(worker.send).not.toHaveBeenCalled();
  });
  it("does not start capture for an incompatible selected language", async () => {
    const { state, sessions, owner, worker } = fixture();
    state.models[1]!.compatible = false;
    await expect(sessions.start(owner, "one")).rejects.toThrow("verified speech model");
    expect(worker.send).not.toHaveBeenCalled();
  });
  it("finishes captured audio when the shortcut is pressed during model warmup", async () => {
    const { sessions, state, owner, worker, deliver } = fixture();
    await sessions.start(owner, "warm");
    sessions.handle({ type: "capture-ready", id: "warm" });
    expect(state.warmingUp).toBe(true);
    sessions.toggle();
    expect(worker.send).toHaveBeenLastCalledWith({ type: "stop", id: "warm" });
    sessions.handle({ type: "listening", id: "warm" });
    expect(state.status).toBe("finalizing");
    sessions.handle({ type: "final", id: "warm", text: "short phrase" });
    expect(deliver).toHaveBeenCalledWith("voice:event", {
      type: "final",
      id: "warm",
      text: "short phrase",
    });
    expect(state.warmingUp).toBe(false);
  });
  it("keeps finals private and does not allow takeover or duplicate delivery", async () => {
    const { sessions, state, owner, deliver, worker } = fixture();
    await sessions.start(owner, "one");
    await expect(sessions.start(owner, "two")).rejects.toThrow("Already");
    sessions.handle({ type: "capture-ready", id: "one" });
    expect(state.status).toBe("starting");
    sessions.handle({ type: "listening", id: "one" });
    sessions.control({} as WebContents, "one", true);
    expect(state.status).toBe("listening");
    sessions.control(owner, "one", true);
    sessions.control(owner, "one", true);
    expect(worker.send).toHaveBeenCalledTimes(2);
    for (const id of ["other", "one", "one"]) sessions.handle({ type: "final", id, text: "draft" });
    expect(deliver).toHaveBeenCalledExactlyOnceWith("voice:event", {
      type: "final",
      id: "one",
      text: "draft",
    });
    expect(state.status).toBe("idle");
  });
  it("cancels on navigation and never redelivers the stale result", async () => {
    const { sessions, state, owner, worker, deliver } = fixture();
    await sessions.start(owner, "one");
    owner.emit("did-navigate");
    sessions.handle({ type: "final", id: "one", text: "draft" });
    expect(state.status).toBe("idle");
    expect(worker.send).toHaveBeenLastCalledWith({ type: "cancel", id: "one" });
    expect(deliver).toHaveBeenCalledExactlyOnceWith("voice:event", {
      type: "cancelled",
      id: "one",
    });
  });
  it("suppresses disabled previews and never passes cleanup to practice", async () => {
    const { sessions, state, owner, worker, deliver } = fixture();
    state.preferences.previewFloaty = false;
    state.preferences.cleanup = "local";
    await sessions.start(owner, "one", false, true);
    sessions.handle({ type: "listening", id: "one" });
    sessions.handle({ type: "partial", id: "one", stable: "text", tentative: "" });
    expect(deliver).not.toHaveBeenCalled();
    sessions.cancel();
    await sessions.start(owner, "practice", true);
    expect(worker.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ cleanup: false }),
      expect.any(Function),
    );
    sessions.cancel();
  });
});
