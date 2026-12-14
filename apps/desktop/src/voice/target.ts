import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type VoiceTargetAvailability = "automatic" | "copy";

export function getVoiceTargetPath(bin: string, platform = process.platform) {
  const name = platform === "win32" ? "bigbud-voice-target.exe" : "bigbud-voice-target";
  return join(bin, name);
}

export function getVoiceTargetAvailability(
  platform = process.platform,
  targetPath = getVoiceTargetPath("."),
  exists: (path: string) => boolean = existsSync,
): VoiceTargetAvailability {
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") return "copy";
  return exists(targetPath) ? "automatic" : "copy";
}

const MAX_TARGET_INSERT_BYTES = 64 * 1024;

export function captureTarget(binary: string, onLost: () => void, onSecure: () => void) {
  const child = spawn(binary, [], {
    stdio: ["pipe", "pipe", "ignore"],
    env:
      process.platform === "win32"
        ? { SystemRoot: process.env.SystemRoot }
        : {
            PATH: "/usr/bin:/bin",
            ...(process.platform === "linux"
              ? {
                  DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
                  XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
                  DISPLAY: process.env.DISPLAY,
                  WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY,
                  HOME: process.env.HOME,
                }
              : {}),
          },
  });
  let signal!: (result: "ready" | "secure" | "unavailable") => void;
  const captured = new Promise<"ready" | "secure" | "unavailable">((resolve) => {
    signal = resolve;
  });
  let ready = false,
    finished = false;
  let deliver: ((success: boolean) => void) | undefined;
  const finish = (inserted = false) => {
    if (finished) return;
    finished = true;
    signal("unavailable");
    clearTimeout(timer);
    if (ready) onLost();
    ready = false;
    deliver?.(inserted);
    child.kill();
  };
  let timer = setTimeout(() => finish(), 1200);
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    if (line === "secure" && !finished) {
      signal("secure");
      if (ready) onSecure();
      finish();
      return;
    }
    if (line === "ready-v1" && !finished) {
      if (ready) return;
      signal("ready");
      clearTimeout(timer);
      ready = true;
      return;
    }
    finish(line === "inserted");
  });
  child.once("error", () => finish());
  child.once("close", () => finish());
  child.stdin.on("error", () => finish());
  child.stdout.on("error", () => finish());
  return {
    captured,
    ready: () => ready,
    close: () => finish(),
    insert: (text: string) =>
      new Promise<boolean>((resolve) => {
        if (
          !ready ||
          finished ||
          deliver ||
          Buffer.byteLength(text, "utf8") === 0 ||
          Buffer.byteLength(text, "utf8") > MAX_TARGET_INSERT_BYTES
        ) {
          resolve(false);
          return;
        }
        deliver = resolve;
        timer = setTimeout(() => finish(), 1500);
        const payload = Buffer.from(text, "utf8");
        const frame = Buffer.allocUnsafe(4 + payload.length);
        frame.writeUInt32BE(payload.length);
        payload.copy(frame, 4);
        child.stdin.end(frame);
      }),
  };
}
