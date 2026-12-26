import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { systemPreferences, type WebContents } from "electron";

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

/** Why nothing was pasted when no target could be captured. */
export function missingTargetDelivery(availability: VoiceTargetAvailability) {
  if (availability !== "copy") return "unavailable";
  return process.platform === "darwin" && !systemPreferences.isTrustedAccessibilityClient(false)
    ? "permission"
    : "copy-only";
}

export function currentVoiceTargetAvailability(targetPath: string): VoiceTargetAvailability {
  if (process.platform === "darwin" && !systemPreferences.isTrustedAccessibilityClient(false)) {
    return "copy";
  }
  return getVoiceTargetAvailability(process.platform, targetPath);
}

export const MAX_TARGET_INSERT_BYTES = 64 * 1024;
export type VoiceDelivery =
  | "posted"
  | "uncertain"
  | "restore-failed"
  | "lost"
  | "unavailable"
  | "permission"
  | "modifiers"
  | "clipboard"
  | "blocked"
  | "copy-only"
  | "helper"
  | "too-long";

/** Where an external dictation lands: the native paste helper or an in-app text target. */
export interface VoiceTarget {
  readonly captured: Promise<"ready" | "secure" | "unavailable">;
  ready(): boolean;
  close(): void;
  insert(text: string): Promise<VoiceDelivery>;
  /** In-app targets confirm delivery from the renderer that received the transcript. */
  acknowledge?(sender: WebContents, id: string, delivered: boolean): void;
}

export function captureTarget(
  binary: string,
  onLost: () => void,
  onSecure: (clipboardWarning?: boolean) => void,
): VoiceTarget {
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
  let deliver: ((result: VoiceDelivery) => void) | undefined;
  let reap: ReturnType<typeof setTimeout> | undefined;
  let failure: VoiceDelivery = "lost";
  const finish = (result: VoiceDelivery = deliver ? "uncertain" : ready ? "lost" : "helper") => {
    if (finished) return;
    finished = true;
    if (!deliver) failure = result;
    signal("unavailable");
    clearTimeout(timer);
    if (ready) onLost();
    ready = false;
    deliver?.(result);
    if (!deliver) child.kill();
    else {
      // EOF cancels a pending paste but lets an in-flight clipboard restore finish.
      child.stdin.end();
      reap = setTimeout(() => child.kill(), 3500);
      reap.unref();
    }
  };
  // Electron waits two seconds before exposing a cold accessibility tree on macOS.
  let timer = setTimeout(() => finish(), process.platform === "darwin" ? 3500 : 1200);
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    if (line === "secure-restore-failed" && !finished) {
      onSecure(true);
      finish();
      return;
    }
    if (line === "secure" && !finished) {
      signal("secure");
      if (ready) onSecure();
      finish();
      return;
    }
    if (line === "ready-v2" && !finished) {
      if (ready) return;
      signal("ready");
      clearTimeout(timer);
      ready = true;
      return;
    }
    if (line === "unavailable" || line === "permission" || line === "lost") finish(line);
    else if (
      deliver &&
      (line === "posted" ||
        line === "restore-failed" ||
        line === "too-long" ||
        line === "clipboard" ||
        line === "modifiers" ||
        line === "blocked")
    )
      finish(line);
    else finish();
  });
  child.once("error", () => finish());
  child.once("close", () => {
    finish();
    clearTimeout(reap);
  });
  child.stdin.on("error", () => finish());
  child.stdout.on("error", () => finish());
  return {
    captured,
    ready: () => ready,
    close: () => finish(),
    insert: (text: string) =>
      new Promise<VoiceDelivery>((resolve) => {
        if (!ready || finished || deliver || !text) {
          resolve(failure);
          return;
        }
        if (Buffer.byteLength(text, "utf8") > MAX_TARGET_INSERT_BYTES) {
          resolve("too-long");
          return;
        }
        deliver = resolve;
        timer = setTimeout(() => finish(), 5000);
        const payload = Buffer.from(text, "utf8");
        const frame = Buffer.allocUnsafe(4 + payload.length);
        frame.writeUInt32BE(payload.length);
        payload.copy(frame, 4);
        child.stdin.write(frame);
      }),
  };
}
