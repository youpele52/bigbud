import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { encodeVoiceFrame, maxVoiceFrameBytes, preloadRequest, VoiceFrames } from "./protocol";
import { hasVoiceMemory } from "./worker.memory";
import { createVoiceStage, recoverVoiceStages } from "./worker.staging";

export class VoiceWorker {
  private child: ChildProcess | null = null;
  private handshake: Promise<void> | null = null;
  private rejectStart: ((reason: Error) => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private pressure: ReturnType<typeof setInterval> | undefined;
  private supportsPreload = false;
  private activeRecordingId: string | undefined;
  private termination: Promise<void> | null = null;
  unload() {
    this.clearIdle();
    const child = this.child;
    if (child)
      void this.send({ type: "unload" }).catch(() => {
        if (this.child === child) this.close();
      });
  }
  constructor(
    private binary: string,
    private root: string,
    private event: (value: Record<string, unknown>) => void,
    private failed: (message: string) => void,
    private mode: "audio" | "shortcuts" | "tts" = "audio",
    private packRoot?: string,
    private external?: import("./pack.external").PackLocations,
  ) {
    if (mode === "tts" && packRoot) void recoverVoiceStages(packRoot).catch(() => undefined);
  }
  private clearIdle() {
    clearTimeout(this.idle);
    clearInterval(this.pressure);
  }
  private retainWhileIdle() {
    this.clearIdle();
    if (!hasVoiceMemory()) return this.unload();
    this.idle = setTimeout(() => this.unload(), 15 * 60_000);
    this.idle.unref();
    this.pressure = setInterval(() => {
      if (!hasVoiceMemory()) this.unload();
    }, 15_000);
    this.pressure.unref();
  }
  preload(model: string, bytes: number) {
    if (!this.child || !this.supportsPreload || this.activeRecordingId || !hasVoiceMemory(bytes))
      return;
    void this.send(preloadRequest(model)).catch(() => undefined);
  }
  private launch() {
    this.supportsPreload = false;
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const env: NodeJS.ProcessEnv = {};
    for (const key of [
      "PATH",
      "SystemRoot",
      "HOME",
      "USERPROFILE",
      "LOCALAPPDATA",
      "TMPDIR",
      "TEMP",
      "TMP",
      "XDG_RUNTIME_DIR",
      "PULSE_SERVER",
      "LANG",
    ])
      if (process.env[key]) env[key] = process.env[key];
    if (this.mode === "tts" && this.packRoot) {
      env.BIGBUD_TTS_PACK_ROOT = this.packRoot;
      if (this.external?.kokoro) env.BIGBUD_TTS_EXTERNAL_KOKORO = this.external.kokoro;
      if (this.external?.kitten) env.BIGBUD_TTS_EXTERNAL_KITTEN = this.external.kitten;
      if (this.external?.["kitten-micro"])
        env.BIGBUD_TTS_EXTERNAL_KITTEN_MICRO = this.external["kitten-micro"];
      if (this.external?.["kitten-mini"])
        env.BIGBUD_TTS_EXTERNAL_KITTEN_MINI = this.external["kitten-mini"];
    }
    if (this.mode === "shortcuts") {
      for (const key of [
        "DISPLAY",
        "XAUTHORITY",
        "WAYLAND_DISPLAY",
        "XDG_SESSION_TYPE",
        "DBUS_SESSION_BUS_ADDRESS",
      ]) {
        if (process.env[key]) env[key] = process.env[key];
      }
    }
    const stage =
      this.mode === "tts" && this.packRoot ? createVoiceStage(this.packRoot) : undefined;
    // Empty is intentionally invalid: no fallback to process temp for neural loads.
    if (this.mode === "tts" && this.packRoot) env.BIGBUD_TTS_STAGE_ROOT = stage?.path ?? "";
    const args = this.mode === "shortcuts" ? ["--shortcuts"] : this.mode === "tts" ? ["--tts"] : [];
    const start = () =>
      spawn(this.binary, args, {
        stdio: ["pipe", "pipe", "ignore"],
        env,
        windowsHide: true,
        cwd: this.root,
      });
    let child: ReturnType<typeof start>;
    try {
      child = start();
    } catch (error) {
      void stage?.close();
      throw error;
    }
    if (stage) {
      stage.record(child.pid);
      child.once("close", () => void stage.close());
    }
    this.child = child;
    const frames = new VoiceFrames();
    let ready = false;
    let epoch: string | undefined;
    let sequence = 0;
    const fail = () => {
      if (this.child !== child) return;
      if (this.mode === "tts") void this.terminate().catch(() => {});
      else this.close();
      this.failed("Voice service stopped. Check the desktop installation and try again.");
    };
    child.once("error", fail);
    child.once("close", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    return new Promise<void>((resolve, reject) => {
      this.rejectStart = reject;
      this.timer = setTimeout(fail, 15000);
      child.stdout.on("data", (data: Buffer) => {
        try {
          frames.push(data, (event) => {
            if (this.child !== child) return;
            if (
              typeof event.epoch !== "string" ||
              !event.epoch ||
              event.sequence !== sequence++ ||
              (ready && epoch !== event.epoch)
            )
              throw new Error("Voice event sequence interrupted");
            if (!ready) {
              epoch = event.epoch;
              const supported = event.capabilities;
              if (
                event.type !== "ready" ||
                event.version !== 1 ||
                event.maxBytes !== maxVoiceFrameBytes ||
                (this.mode === "audio" &&
                  (!Array.isArray(supported) ||
                    !["scan", "verify", "dictation", "cleanup", "hold-lease"].every((cap) =>
                      supported.includes(cap),
                    ))) ||
                (this.mode === "tts" &&
                  (!Array.isArray(supported) || supported.length !== 1 || supported[0] !== "tts"))
              )
                throw new Error("Voice protocol mismatch");
              clearTimeout(this.timer);
              this.supportsPreload =
                this.mode === "audio" && Array.isArray(supported) && supported.includes("preload");
              ready = true;
              this.rejectStart = undefined;
              resolve();
              return;
            }
            if (
              (event.type === "final" || event.type === "cancelled" || event.type === "error") &&
              typeof this.activeRecordingId === "string" &&
              event.id === this.activeRecordingId
            ) {
              this.activeRecordingId = undefined;
              this.retainWhileIdle();
            }
            this.event(event);
          });
        } catch {
          fail();
        }
      });
      child.stdin.write(
        encodeVoiceFrame({
          type: "hello",
          version: 1,
          ...(this.mode === "audio" || this.mode === "tts" ? { root: this.root } : {}),
        }),
      );
    });
  }
  async send(message: object, current?: () => boolean) {
    this.handshake ??= this.launch();
    const child = this.child;
    await this.handshake;
    if (current && !current()) throw new Error("Voice activation expired");
    if (!child?.stdin || this.child !== child || child.stdin.destroyed)
      throw new Error("Voice unavailable");
    const frame = encodeVoiceFrame(message);
    if (child.stdin.writableLength + frame.length > maxVoiceFrameBytes + 4)
      throw new Error("Voice busy");
    if ("type" in message && message.type === "start") {
      this.clearIdle();
      this.activeRecordingId =
        "id" in message && typeof message.id === "string" ? message.id : undefined;
    }
    child.stdin.write(frame);
    if ("type" in message && message.type === "preload" && !this.activeRecordingId)
      this.retainWhileIdle();
  }
  terminate(): Promise<void> {
    if (this.termination) return this.termination;
    this.clearIdle();
    clearTimeout(this.timer);
    this.rejectStart?.(new Error("Voice worker terminated"));
    this.rejectStart = undefined;
    this.activeRecordingId = undefined;
    const child = this.child;
    this.child = null;
    this.handshake = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    let resolveTermination!: () => void;
    let rejectTermination!: (error: Error) => void;
    const termination = new Promise<void>((resolve, reject) => {
      resolveTermination = resolve;
      rejectTermination = reject;
    });
    this.termination = termination;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) rejectTermination(error);
      else resolveTermination();
    };
    const timer = setTimeout(() => finish(new Error("Voice worker exit was not confirmed")), 1500);
    child.once("close", () => {
      finish();
      if (this.termination === termination) this.termination = null;
    });
    try {
      child.kill("SIGKILL");
    } catch {
      finish(new Error("Voice worker could not be terminated"));
    }
    return termination;
  }
  close() {
    this.clearIdle();
    clearTimeout(this.timer);
    this.rejectStart?.(new Error("Voice helper unavailable"));
    this.rejectStart = undefined;
    this.activeRecordingId = undefined;
    const child = this.child;
    this.child = null;
    this.handshake = null;
    if (!child) return;
    child.stdin?.end();
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => child.kill("SIGKILL"), 1500);
      timer.unref();
      child.once("close", () => clearTimeout(timer));
    }
  }
}
