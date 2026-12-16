import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { encodeVoiceFrame, maxVoiceFrameBytes, VoiceFrames } from "./protocol";

export class VoiceWorker {
  private child: ChildProcess | null = null;
  private handshake: Promise<void> | null = null;
  private rejectStart: ((reason: Error) => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private activeRecordingId: string | undefined;
  private termination: Promise<void> | null = null;
  unload() {
    clearTimeout(this.idle);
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
    private packages?: { digests: readonly string[]; runtime: boolean },
  ) {}
  private launch() {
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
    const child = spawn(
      this.binary,
      this.mode === "shortcuts" ? ["--shortcuts"] : this.mode === "tts" ? ["--tts"] : [],
      {
        stdio: ["pipe", "pipe", "ignore"],
        env,
        windowsHide: true,
        cwd: this.root,
      },
    );
    this.child = child;
    const frames = new VoiceFrames();
    let ready = false;
    let epoch: string | undefined;
    let sequence = 0;
    const fail = () => {
      if (this.child !== child) return;
      if (this.mode === "tts" || this.packages?.runtime) void this.terminate().catch(() => {});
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
              if (this.packages) {
                const pins = event.packageDigests;
                if (
                  !Array.isArray(supported) ||
                  !supported.includes("packages-v1") ||
                  (this.packages.runtime && !supported.includes("sherpa-onnx-2.0.4")) ||
                  !Array.isArray(pins) ||
                  pins.length !== this.packages.digests.length ||
                  !this.packages.digests.every((pin) => pins.includes(pin))
                )
                  throw new Error("Voice package mismatch");
              }
              clearTimeout(this.timer);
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
              clearTimeout(this.idle);
              this.idle = setTimeout(() => this.unload(), 60_000);
              this.idle.unref();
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
          ...(this.packages ? { packageDigests: this.packages.digests } : {}),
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
      clearTimeout(this.idle);
      this.activeRecordingId =
        "id" in message && typeof message.id === "string" ? message.id : undefined;
    }
    child.stdin.write(frame);
  }
  terminate(): Promise<void> {
    if (this.termination) return this.termination;
    clearTimeout(this.idle);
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
    clearTimeout(this.idle);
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
