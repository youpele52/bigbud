import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { describe, it, expect, vi } from "vitest";
import { defaults, initialState } from "./preferences";
import type { VoiceWorker } from "./worker";
import { VoiceSessions } from "./session";
const getMediaAccessStatus = vi.hoisted(() => vi.fn(() => "granted"));
const external = vi.hoisted(() => ({
  prepare: vi.fn(async () => {}),
  show: vi.fn(),
  recover: vi.fn(),
  notify: vi.fn(),
  close: vi.fn(),
  captureTarget: vi.fn(),
  focusedWindow: vi.fn((): object | null => null),
}));
vi.mock("./indicator", () => ({
  Indicator: class {
    prepare = external.prepare;
    show = external.show;
    recover = external.recover;
    text = vi.fn();
    update = vi.fn();
    close = external.close;
  },
}));
vi.mock("./target", () => ({
  currentVoiceTargetAvailability: () => "automatic",
  captureTarget: external.captureTarget,
}));
vi.mock("electron", () => ({
  systemPreferences: { getMediaAccessStatus },
  BrowserWindow: { getFocusedWindow: external.focusedWindow },
  Notification: class {
    static isSupported() {
      return true;
    }
    constructor(private options: object) {}
    show() {
      external.notify(this.options);
    }
  },
}));
function fixture(silence?: () => Promise<void>) {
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
  const setup = vi.fn();
  const publish = vi.fn();
  const sessions = new VoiceSessions(
    state,
    worker as unknown as VoiceWorker,
    "",
    publish,
    vi.fn(),
    setup,
    undefined,
    silence,
  );
  const deliver = vi.fn();
  const owner = Object.assign(new EventEmitter(), {
    send: deliver,
    isDestroyed: () => false,
  }) as unknown as WebContents;
  return { state, sessions, worker, owner, deliver, setup, publish };
}
describe("voice sessions", () => {
  it.runIf(process.platform !== "linux")(
    "cancels a stale start and guides permission recovery without recording",
    async () => {
      const { state, sessions, worker, owner, deliver, setup, publish } = fixture();
      state.microphone = "granted";
      getMediaAccessStatus.mockReturnValueOnce("denied");
      await sessions.start(owner, "blocked");
      expect(state.microphone).toBe("denied");
      expect(state.status).toBe("idle");
      expect(publish).toHaveBeenCalledBefore(setup);
      expect(deliver).toHaveBeenCalledWith("voice:event", { type: "cancelled", id: "blocked" });
      expect(worker.send).not.toHaveBeenCalled();
      await sessions.start(owner, "retry");
      expect(worker.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "start", id: "retry" }),
        expect.any(Function),
      );
      sessions.cancel();
    },
  );
  it.runIf(process.platform !== "linux")(
    "directs an external hold to setup before access without starting a worker",
    async () => {
      const { sessions, setup, worker } = fixture();
      getMediaAccessStatus.mockReturnValueOnce("not-determined");
      await sessions.start(null, "hold", false, false, {
        token: "press",
        hold: true,
        valid: () => true,
        confirm: vi.fn(),
      });
      expect(setup).toHaveBeenCalledOnce();
      expect(worker.send).not.toHaveBeenCalled();
    },
  );
  it.runIf(process.platform === "darwin")(
    "lets the native helper verify the front app before preparing the pill even with stale Electron focus",
    async () => {
      const { sessions } = fixture();
      external.focusedWindow.mockReturnValue({});
      external.prepare.mockClear();
      external.captureTarget.mockClear();
      external.captureTarget.mockReturnValueOnce({
        captured: Promise.resolve("ready"),
        close: vi.fn(),
      });
      const start = sessions.start(null, "stale");
      expect(external.captureTarget).toHaveBeenCalledOnce();
      expect(external.prepare).not.toHaveBeenCalled();
      await start;
      expect(external.prepare).toHaveBeenCalledOnce();
      sessions.cancel();
      external.focusedWindow.mockReset();
    },
  );
  it("routes dictation to a focused in-app terminal instead of the native helper", async () => {
    const { sessions, worker } = fixture();
    external.focusedWindow.mockReturnValue({ webContents: { id: 7 } });
    external.captureTarget.mockClear();
    sessions.textTargets.set(7, "terminal-a");
    await sessions.start(null, "terminal");
    expect(external.captureTarget).not.toHaveBeenCalled();
    expect(worker.send).toHaveBeenCalledOnce();
    sessions.cancel();
    external.focusedWindow.mockReset();
  });
  it.each(["secure", "ready", "cancelled"])(
    "guards external indicator preparation and capture: %s",
    async (result) => {
      const { sessions, state, worker } = fixture();
      let complete!: (result: string) => void;
      const captured = new Promise<string>((resolve) => {
        complete = resolve;
      });
      external.prepare.mockClear();
      external.show.mockClear();
      external.close.mockClear();
      external.captureTarget.mockReturnValueOnce({ captured, close: vi.fn() });
      const start = sessions.start(null, "external");
      expect(external.prepare).toHaveBeenCalledTimes(process.platform === "darwin" ? 0 : 1);
      expect(external.show).not.toHaveBeenCalled();
      expect(worker.send).not.toHaveBeenCalled();
      if (result === "cancelled") sessions.cancel();
      complete(result === "secure" ? "secure" : "ready");
      await start;
      if (result === "ready") {
        expect(external.show).toHaveBeenCalledBefore(worker.send);
        expect(worker.send).toHaveBeenCalledOnce();
        sessions.cancel();
      } else {
        expect(external.show).not.toHaveBeenCalled();
        expect(worker.send).not.toHaveBeenCalled();
      }
      expect(external.close).toHaveBeenCalledOnce();
      expect(state.status).toBe("idle");
    },
  );
  it.each(["secure", "restore-failed", "after-close"])(
    "never offers a secure transcript: %s",
    async (reason) => {
      const { sessions, state } = fixture();
      external.notify.mockClear();
      external.recover.mockClear();
      let secure!: (warn: boolean) => void;
      external.captureTarget.mockImplementationOnce((_binary, _lost, onSecure) => {
        secure = onSecure;
        return {
          captured: Promise.resolve("ready"),
          close: vi.fn(),
          insert: async () => {
            if (reason === "after-close") sessions.cancel();
            secure(reason !== "secure");
            return "uncertain";
          },
        };
      });
      await sessions.start(null, "protected");
      sessions.handle({ type: "final", id: "protected", text: "private words" });
      await Promise.resolve();
      expect(state.status).toBe("idle");
      expect(external.recover).not.toHaveBeenCalled();
      expect(external.notify.mock.calls).toEqual(
        reason === "restore-failed"
          ? [[{ title: "bigbud voice", body: "Check your clipboard" }]]
          : [],
      );
    },
  );
  it.each(["posted", "uncertain", "lost", "restore-failed"])(
    "settles external dictation once: %s",
    async (result) => {
      const { sessions, state } = fixture();
      const insert = vi.fn(async () => result);
      external.close.mockClear();
      external.recover.mockClear();
      external.captureTarget.mockReturnValueOnce({
        captured: Promise.resolve("ready"),
        insert,
        close: vi.fn(),
      });
      await sessions.start(null, "once");
      const final = { type: "final", id: "once", text: "test transcript" };
      sessions.handle(final);
      sessions.handle(final);
      await vi.waitFor(() => expect(state.status).toBe("idle"));
      expect(insert).toHaveBeenCalledExactlyOnceWith(final.text);
      if (result === "posted") {
        expect(external.close).toHaveBeenCalledOnce();
        expect(external.recover).not.toHaveBeenCalled();
      } else {
        expect(external.recover).toHaveBeenCalledExactlyOnceWith(final.text, result);
        expect(external.close).not.toHaveBeenCalled();
        sessions.cancel();
        expect(external.close).toHaveBeenCalledOnce();
      }
    },
  );
  it("forwards levels while warming but not before capture or after stop", async () => {
    const { sessions, owner, deliver } = fixture();
    await sessions.start(owner, "warm");
    const level = { type: "level", id: "warm", level: 0.5 };
    sessions.handle(level);
    expect(deliver).not.toHaveBeenCalled();
    sessions.handle({ type: "capture-ready", id: "warm" });
    sessions.handle(level);
    expect(deliver).toHaveBeenCalledExactlyOnceWith("voice:event", level);
    sessions.stop();
    sessions.handle(level);
    expect(deliver).toHaveBeenCalledOnce();
    sessions.cancel();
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
