import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  existsSync,
  linkSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join, isAbsolute } from "node:path";
import { homedir } from "node:os";
import type { ReadbackPreferences, VoicePreferences, VoiceState } from "@bigbud/contracts/voice";
import { defaultReadback, parseReadbackPreferences } from "./preferences.readback";

export const defaults: VoicePreferences = {
  enabled: false,
  dictationEnabled: true,
  paused: false,
  global: true,
  shortcut: "Alt+V",
  activation: "hold",
  language: "en",
  model: null,
  device: null,
  preferLive: false,
  preloadModel: false,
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
    if (!Object.hasOwn(defaults, key) && key !== "activationAcknowledged")
      throw new Error("Unknown voice preference");
    if (key === "activation" && (item === "hold" || item === "toggle")) continue;
    if (key === "activationAcknowledged" && typeof item === "boolean") continue;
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

type FileStatus = "absent" | "v1" | "v2" | "v3" | "unsupported" | "malformed";

export class VoiceSettings {
  readonly file: string;
  readonly recoveryFile: string;
  roots: string[] = [];
  forgotten: string[] = [];
  preferences: VoicePreferences;
  readback: ReadbackPreferences = { ...defaultReadback };
  fileStatus: FileStatus = "absent";
  settingsReadOnly = false;
  private sourceIdentity: string | null = null;

  constructor(
    private directory: string,
    language: string,
    private beforeReplace?: () => void,
    // Voice folders of the other bigbud builds (see channelRoots.ts).
    private siblings: readonly string[] = [],
  ) {
    this.file = join(directory, "voice.json");
    this.recoveryFile = this.file + ".v1-recovery";
    const base = language.split("-")[0] ?? "en";
    this.preferences = {
      ...defaults,
      language: /^en-NG$/i.test(language) ? "en-NG" : /^[a-z]{2,3}$/.test(base) ? base : "en",
    };
    try {
      if (readdirSync(directory).some((name) => /^voice\.json\.[\da-f-]+\.conflict$/.test(name))) {
        this.settingsReadOnly = true;
        return;
      }
      const source = readFileSync(this.file);
      this.sourceIdentity = identity(source);
      const saved = JSON.parse(source.toString("utf8"));
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error();
      if (
        Object.keys(saved).some(
          (key) => !["version", "preferences", "roots", "forgotten", "readback"].includes(key),
        )
      )
        throw new Error("Unknown voice settings field");
      if (saved.version !== 1 && saved.version !== 2 && saved.version !== 3) {
        this.fileStatus = "unsupported";
        this.settingsReadOnly = true;
        return;
      }
      if (saved.version >= 2 && !saved.preferences?.activation) throw new Error();
      if (saved.version !== 3 && Object.hasOwn(saved, "readback")) throw new Error();
      if (saved.version === 3 && !Object.hasOwn(saved, "readback")) throw new Error();
      const preferences = parsePreferences(saved.preferences);
      const readback =
        saved.version === 3
          ? { ...defaultReadback, ...parseReadbackPreferences(saved.readback) }
          : { ...defaultReadback };
      if (
        (saved.roots !== undefined &&
          (!Array.isArray(saved.roots) ||
            saved.roots.length > 16 ||
            !saved.roots.every((path: unknown) => typeof path === "string" && isAbsolute(path)))) ||
        (saved.forgotten !== undefined &&
          (!Array.isArray(saved.forgotten) ||
            saved.forgotten.length > 22 ||
            !saved.forgotten.every(validId)))
      )
        throw new Error("Invalid voice settings metadata");
      this.fileStatus = saved.version === 1 ? "v1" : saved.version === 2 ? "v2" : "v3";
      this.readback = readback;
      this.preferences = {
        ...this.preferences,
        ...preferences,
        activation: preferences.activation ?? "hold",
        ...(saved.version === 1 ? { activationAcknowledged: false } : {}),
      };
      if (saved.forgotten) this.forgotten = saved.forgotten;
      if (saved.roots) this.roots = saved.roots;
    } catch {
      if (existsSync(this.file)) {
        this.fileStatus = "malformed";
        this.settingsReadOnly = true;
      }
    }
  }

  get activationAcknowledged() {
    return (
      (this.fileStatus === "v2" || this.fileStatus === "v3") &&
      this.preferences.activationAcknowledged === true
    );
  }

  get activationMigrationPending() {
    return this.preferences.enabled && this.preferences.activationAcknowledged !== true;
  }

  private checkedSource() {
    if (this.settingsReadOnly)
      throw new Error("Voice settings are read-only; the file was not changed.");
    const source = existsSync(this.file) ? readFileSync(this.file) : null;
    if (identity(source) !== this.sourceIdentity) {
      this.settingsReadOnly = true;
      throw new Error("Voice settings changed on disk. Reload before saving.");
    }
    return source;
  }

  save(
    preferences: VoicePreferences,
    roots = this.roots,
    forgotten = this.forgotten,
    readback: ReadbackPreferences = this.readback,
  ) {
    const source = this.checkedSource();
    const next = { ...preferences, activation: preferences.activation ?? "hold" };
    const nextReadback = { ...defaultReadback, ...parseReadbackPreferences(readback) };
    if (next.activation !== "hold" && next.activation !== "toggle")
      throw new Error("Invalid voice activation mode");
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    if (this.fileStatus === "v1" && source) {
      if (existsSync(this.recoveryFile)) {
        if (identity(readFileSync(this.recoveryFile)) !== identity(source)) {
          this.settingsReadOnly = true;
          throw new Error("Voice recovery copy does not match the saved profile.");
        }
      } else {
        writeFileSync(this.recoveryFile, source, { flag: "wx", mode: 0o600 });
      }
    }
    const temp = `${this.file}.${randomUUID()}.tmp`;
    const displaced = `${this.file}.${randomUUID()}.conflict`;
    const bytes = Buffer.from(
      JSON.stringify({ version: 3, preferences: next, roots, forgotten, readback: nextReadback }),
    );
    writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
    try {
      this.beforeReplace?.();
      if (source) {
        renameSync(this.file, displaced);
        if (identity(readFileSync(displaced)) !== this.sourceIdentity) {
          this.restoreDisplaced(displaced);
          this.settingsReadOnly = true;
          throw new Error("Voice settings changed during save. Reload before saving.");
        }
      }
      try {
        linkSync(temp, this.file);
        if (identity(readFileSync(this.file)) !== identity(bytes)) {
          throw new Error("Voice settings changed during save. Reload before saving.");
        }
      } catch (error) {
        if (source && existsSync(displaced)) this.restoreDisplaced(displaced);
        this.settingsReadOnly = true;
        throw error;
      }
      unlinkSync(temp);
      if (source && existsSync(displaced)) unlinkSync(displaced);
    } catch (error) {
      if (existsSync(temp)) unlinkSync(temp);
      this.settingsReadOnly = true;
      throw error;
    }
    this.sourceIdentity = identity(bytes);
    this.fileStatus = "v3";
    this.preferences = next;
    this.readback = nextReadback;
    this.roots = roots;
    this.forgotten = forgotten;
  }

  exportDisabledV1(): void {
    this.checkedSource();
    const {
      activation: _activation,
      activationAcknowledged: _acknowledged,
      dictationEnabled: _dictationEnabled,
      preloadModel: _preloadModel,
      ...preferences
    } = this.preferences;
    const exportPath = join(this.directory, "voice.json.v1-disabled");
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeFileSync(
      exportPath,
      JSON.stringify({
        version: 1,
        preferences: { ...preferences, enabled: false },
        roots: this.roots,
        forgotten: this.forgotten,
      }),
      { flag: "wx", mode: 0o600 },
    );
  }

  exportRecovery(): void {
    if (!this.settingsReadOnly || !["malformed", "unsupported"].includes(this.fileStatus))
      throw new Error("Recovery export is available only for unsupported or malformed settings.");
    const initialPath = lstatSync(this.file);
    if (!initialPath.isFile()) throw new Error("Voice settings source is not a regular file.");
    const descriptor = openSync(this.file, constants.O_RDONLY | constants.O_NOFOLLOW);
    let source: Buffer;
    try {
      const before = fstatSync(descriptor);
      if (!before.isFile() || initialPath.dev !== before.dev || initialPath.ino !== before.ino)
        throw new Error("Voice settings source is not a regular file.");
      source = readFileSync(descriptor);
      const after = fstatSync(descriptor);
      const currentPath = lstatSync(this.file);
      if (
        !currentPath.isFile() ||
        currentPath.dev !== after.dev ||
        currentPath.ino !== after.ino ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs ||
        identity(source) !== this.sourceIdentity
      )
        throw new Error("Voice settings changed on disk. Reload before recovery export.");
    } finally {
      closeSync(descriptor);
    }

    const recoveryDirectory = join(this.directory, "voice-recovery");
    mkdirSync(recoveryDirectory, { mode: 0o700 });
    writeFileSync(join(recoveryDirectory, "original.bin"), source, { flag: "wx", mode: 0o600 });
    const { preloadModel: _preloadModel, ...recoveryDefaults } = defaults;
    writeFileSync(
      join(recoveryDirectory, "voice.json"),
      JSON.stringify({
        version: 2,
        preferences: { ...recoveryDefaults, enabled: false },
        roots: [],
        forgotten: [],
      }),
      { flag: "wx", mode: 0o600 },
    );
  }

  private restoreDisplaced(displaced: string) {
    try {
      linkSync(displaced, this.file);
    } catch (error) {
      if (existsSync(this.file)) return;
      throw error;
    }
    unlinkSync(displaced);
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
    // Other bigbud builds' managed models come before the large Hugging Face
    // cache so the scanner's entry budget reaches them first.
    const siblings = this.siblings.map((dir) => join(dir, "models"));
    return [
      ...new Set([...(hex ? [join(hex, "models")] : []), ...siblings, hub, ...this.roots]),
    ].filter((s) => isAbsolute(s) && s !== home && !s.startsWith("\\\\"));
  }
}

function identity(source: Buffer | null) {
  return source === null ? null : createHash("sha256").update(source).digest("hex");
}
