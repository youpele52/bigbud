import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { homedir } from "node:os";
import type { VoicePreferences, VoiceState } from "@bigbud/contracts/voice";

export const defaults: VoicePreferences = {
  enabled: false,
  paused: false,
  global: true,
  shortcut: "Alt+V",
  language: "en",
  model: null,
  device: null,
  preferLive: false,
  previewMain: true,
  previewFloaty: true,
  previewExternal: false,
  waveform: true,
  cleanup: "off",
};
export function parsePreferences(value: unknown): Partial<VoicePreferences> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid voice preferences");
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(defaults, key)) throw new Error("Unknown voice preference");
    if (key === "model" && (item === null || validId(item))) continue;
    if (
      key === "device" &&
      (item === null || (typeof item === "string" && item.length <= 512 && !item.includes("\0")))
    )
      continue;
    if (key === "language" && typeof item === "string" && /^[a-zA-Z-]{2,16}$/.test(item)) continue;
    if (
      key === "shortcut" &&
      typeof item === "string" &&
      item.length < 80 &&
      /^(?:(?:CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|Shift|Super|Meta)\+){1,4}(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space)$/i.test(
        item,
      )
    )
      continue;
    if (key === "cleanup" && (item === "local" || item === "off")) continue;
    if (typeof defaults[key as keyof VoicePreferences] === "boolean" && typeof item === "boolean")
      continue;
    throw new Error("Unsupported voice preference");
  }
  return value as Partial<VoicePreferences>;
}
export function validId(id: unknown): id is string {
  return typeof id === "string" && /^[\w-]{1,128}$/.test(id);
}
export function initialState(preferences: VoicePreferences): VoiceState {
  return {
    preferences,
    models: [],
    recommended: null,
    devices: [],
    microphone: "unknown",
    shortcutActive: false,
    download: null,
    status: "idle",
    sessionId: null,
    scanning: false,
    error: null,
    externalDelivery: "copy",
  };
}
export class VoiceSettings {
  readonly file: string;
  roots: string[] = [];
  forgotten: string[] = [];
  preferences: VoicePreferences;
  constructor(
    private directory: string,
    language: string,
  ) {
    this.file = join(directory, "voice.json");
    this.preferences = { ...defaults, language: /^[a-z]{2,3}$/.test(language) ? language : "en" };
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8"));
      if (saved.version !== 1) return;
      this.preferences = { ...this.preferences, ...parsePreferences(saved.preferences) };
      if (Array.isArray(saved.forgotten))
        this.forgotten = saved.forgotten.filter(validId).slice(0, 20);
      if (Array.isArray(saved.roots))
        this.roots = saved.roots
          .filter((v: unknown) => typeof v === "string" && isAbsolute(v))
          .slice(0, 16);
    } catch {
      return;
    }
  }
  save(preferences: VoicePreferences, roots = this.roots, forgotten = this.forgotten) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const temp = this.file + ".tmp";
    writeFileSync(temp, JSON.stringify({ version: 1, preferences, roots, forgotten }), {
      mode: 0o600,
    });
    renameSync(temp, this.file);
    this.preferences = preferences;
    this.roots = roots;
    this.forgotten = forgotten;
  }
  discoveryRoots() {
    const home = homedir();
    const env = process.env;
    const base =
      process.platform === "darwin"
        ? join(home, "Library", "Application Support")
        : process.platform === "win32"
          ? env.LOCALAPPDATA
          : env.XDG_DATA_HOME || join(home, ".local", "share");
    const hex = env.HEX_APPLICATION_SUPPORT_DIR || (base && join(base, "hex"));
    const hub = env.HF_HUB_CACHE || join(env.HF_HOME || join(home, ".cache", "huggingface"), "hub");
    return [...new Set([...(hex ? [join(hex, "models")] : []), hub, ...this.roots])].filter(
      (s) => isAbsolute(s) && s !== home && !s.startsWith("\\\\"),
    );
  }
}
