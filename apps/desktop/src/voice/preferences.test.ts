import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { VoiceSettings, defaults, parsePreferences } from "./preferences";
import { defaultReadback, parseReadbackPreferences } from "./preferences.readback";

it("preserves Nigerian English on first setup and reloads all forgotten recognizers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    expect(new VoiceSettings(directory, "en-US").preferences.language).toBe("en");
    const settings = new VoiceSettings(directory, "en-NG");
    expect(settings.preferences.language).toBe("en-NG");
    const ids = Array.from({ length: 22 }, (_, i) => `model-${i}`);
    settings.save({ ...settings.preferences, language: "pcm" }, [], ids);
    const restored = new VoiceSettings(directory, "en-NG");
    expect(restored.preferences.language).toBe("pcm");
    expect(restored.forgotten).toEqual(ids);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("only preloads after explicit opt-in and persists the setting across launches", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const settings = new VoiceSettings(directory, "en");
    expect(settings.preferences.preloadModel).toBe(false);
    await writeFile(
      settings.file,
      JSON.stringify({
        version: 3,
        preferences: { enabled: true, activation: "hold", model: "whisper" },
        readback: defaultReadback,
      }),
    );
    const existing = new VoiceSettings(directory, "en");
    expect(existing.preferences.preloadModel).toBe(false);
    expect(() => parsePreferences({ preloadModel: "yes" })).toThrow();
    existing.save({ ...existing.preferences, ...parsePreferences({ preloadModel: true }) });
    const restored = new VoiceSettings(directory, "en");
    expect(restored.preferences.preloadModel).toBe(true);
    restored.save({ ...restored.preferences, preloadModel: false });
    expect(new VoiceSettings(directory, "en").preferences.preloadModel).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("defaults missing activation to hold without rewriting the legacy file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const source = JSON.stringify({
      version: 1,
      preferences: { ...defaults, activation: undefined, enabled: true, shortcut: "Command+K" },
      roots: ["/models"],
      forgotten: ["old-model"],
    });
    await writeFile(join(directory, "voice.json"), source);
    const settings = new VoiceSettings(directory, "en");
    expect(settings.preferences.activation).toBe("hold");
    expect(settings.activationMigrationPending).toBe(true);
    expect(await readFile(settings.file, "utf8")).toBe(source);
    settings.save({ ...settings.preferences, language: "fr" });
    expect(settings.activationMigrationPending).toBe(true);
    expect(JSON.parse(await readFile(settings.file, "utf8"))).toMatchObject({
      version: 3,
      preferences: { activation: "hold", enabled: true, language: "fr", dictationEnabled: true },
      readback: {
        enabled: true,
        acknowledged: false,
        mode: "full",
        voice: null,
        rate: 1,
        includeCode: false,
        includePaths: true,
        includeUrls: true,
      },
      roots: ["/models"],
      forgotten: ["old-model"],
    });
    expect(await readFile(settings.recoveryFile, "utf8")).toBe(source);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("loads v1 and v2 unchanged with default, unacknowledged readback", async () => {
  for (const version of [1, 2]) {
    const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
    try {
      await writeFile(
        join(directory, "voice.json"),
        JSON.stringify({
          version,
          preferences: { ...defaults, activation: "hold", dictationEnabled: undefined },
        }),
      );
      const settings = new VoiceSettings(directory, "en");
      expect(settings.fileStatus).toBe(`v${version}`);
      expect(settings.preferences.dictationEnabled).toBe(true);
      expect(settings.readback).toEqual(defaultReadback);
      expect(settings.readback.acknowledged).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

it("does not trust an activation acknowledgement stored by a v1 reader", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    await writeFile(
      join(directory, "voice.json"),
      JSON.stringify({ version: 1, preferences: { ...defaults, activationAcknowledged: true } }),
    );
    const settings = new VoiceSettings(directory, "en");
    expect(settings.preferences.activationAcknowledged).toBe(false);
    expect(settings.activationAcknowledged).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("records explicit activation acknowledgement in the same v3 save", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const settings = new VoiceSettings(directory, "en");
    expect(() => settings.exportRecovery()).toThrow("only for unsupported or malformed");
    settings.save({
      ...defaults,
      enabled: true,
      activation: "toggle",
      activationAcknowledged: true,
    });
    const saved = JSON.parse(await readFile(settings.file, "utf8"));
    expect(saved).toMatchObject({
      version: 3,
      preferences: { enabled: true, activation: "toggle", activationAcknowledged: true },
      readback: {
        enabled: true,
        acknowledged: false,
        mode: "full",
        voice: null,
        rate: 1,
        includeCode: false,
        includePaths: true,
        includeUrls: true,
      },
    });
    expect(settings.activationMigrationPending).toBe(false);
    expect(settings.activationAcknowledged).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  ["unsupported version", '{"version":4,"preferences":{}}'],
  ["malformed preferences", '{"version":1,"preferences":{"mystery":true}}'],
  ["v3 without readback", '{"version":3,"preferences":{"activation":"hold"}}'],
  ["unknown file field", '{"version":1,"preferences":{},"extra":true}'],
  ["invalid JSON", "{"],
])("blocks writes for %s files", async (_label, source) => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    await writeFile(join(directory, "voice.json"), source);
    const settings = new VoiceSettings(directory, "en");
    expect(settings.settingsReadOnly).toBe(true);
    expect(() => settings.save(defaults)).toThrow();
    expect(() => settings.exportDisabledV1()).toThrow();
    expect(await readFile(settings.file, "utf8")).toBe(source);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  ["unsupported", '{"version":99,"opaque":[1,2,3]}'],
  ["malformed", '{"version":1,"preferences":{"unknown":true}}'],
])("exports %s settings to an isolated recovery profile", async (_label, original) => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const sourcePath = join(directory, "voice.json");
    await writeFile(sourcePath, original);
    const settings = new VoiceSettings(directory, "en");
    expect(settings.settingsReadOnly).toBe(true);
    settings.exportRecovery();

    const recoveryDirectory = join(directory, "voice-recovery");
    expect(await readFile(sourcePath, "utf8")).toBe(original);
    expect(await readFile(join(recoveryDirectory, "original.bin"), "utf8")).toBe(original);
    const { preloadModel: _preloadModel, ...recoveryDefaults } = defaults;
    expect(JSON.parse(await readFile(join(recoveryDirectory, "voice.json"), "utf8"))).toStrictEqual(
      {
        version: 2,
        preferences: recoveryDefaults,
        roots: [],
        forgotten: [],
      },
    );
    expect((await stat(recoveryDirectory)).mode & 0o777).toBe(0o700);
    expect((await stat(join(recoveryDirectory, "original.bin"))).mode & 0o777).toBe(0o600);
    expect((await stat(join(recoveryDirectory, "voice.json"))).mode & 0o777).toBe(0o600);
    expect(() => settings.exportRecovery()).toThrow();
    expect(await readFile(join(recoveryDirectory, "original.bin"), "utf8")).toBe(original);
    expect(settings.settingsReadOnly).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.for([
  [{ mode: "summary", useChatModelFallback: true }, "full"],
  [{ mode: "summary", useChatModelFallback: false }, "full"],
  [{ mode: "summary" }, "summary"],
  [{ mode: "full" }, "full"],
] as const)("moves only Summary-default-era settings %j to Full once", async ([readback, mode]) => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    await writeFile(
      join(directory, "voice.json"),
      JSON.stringify({ version: 3, preferences: defaults, readback }),
    );
    const settings = new VoiceSettings(directory, "en");
    expect(settings.readback.mode).toBe(mode);
    expect(settings.readback).not.toHaveProperty("useChatModelFallback");
    // Choosing Summary afterwards sticks: the marker key is never written back.
    settings.save(defaults, undefined, undefined, { ...settings.readback, mode: "summary" });
    const saved = JSON.parse(await readFile(settings.file, "utf8"));
    expect(saved.readback).not.toHaveProperty("useChatModelFallback");
    expect(new VoiceSettings(directory, "en").readback.mode).toBe("summary");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("saves dictation and readback preferences atomically as v3", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const settings = new VoiceSettings(directory, "en");
    const readback = {
      ...defaultReadback,
      enabled: false,
      acknowledged: true,
      mode: "full" as const,
    };
    settings.save({ ...defaults, dictationEnabled: false }, undefined, undefined, readback);
    const saved = JSON.parse(await readFile(settings.file, "utf8"));
    expect(saved).toEqual({
      version: 3,
      preferences: { ...defaults, dictationEnabled: false, activation: "hold" },
      roots: [],
      forgotten: [],
      readback,
    });
    const reloaded = new VoiceSettings(directory, "en");
    expect(reloaded.preferences.dictationEnabled).toBe(false);
    expect(reloaded.readback).toEqual(readback);
    expect(parseReadbackPreferences({ mode: "summary", rate: 1.2 })).toEqual({
      mode: "summary",
      rate: 1.2,
    });
    expect(() => parseReadbackPreferences({ useChatModelFallback: "false" })).toThrow();
    expect(() => parseReadbackPreferences({ mystery: true })).toThrow();
    expect(() => parseReadbackPreferences({ enabled: "yes" })).toThrow();
    expect(() => parseReadbackPreferences({ rate: 2.1 })).toThrow();
    expect(() => parseReadbackPreferences({ voice: "" })).toThrow();
    expect(() => parseReadbackPreferences({ voice: "voice\0id" })).toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("rejects symlink and non-regular recovery sources", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const target = join(directory, "target.json");
    const sourcePath = join(directory, "voice.json");
    await writeFile(target, '{"version":99}');
    await symlink(target, sourcePath);
    const symlinkSettings = new VoiceSettings(directory, "en");
    expect(() => symlinkSettings.exportRecovery()).toThrow();
    expect(await readFile(target, "utf8")).toBe('{"version":99}');
    await rm(sourcePath);
    await rm(target);
    await mkdir(sourcePath);
    const directorySettings = new VoiceSettings(directory, "en");
    expect(() => directorySettings.exportRecovery()).toThrow("regular file");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("preserves an external edit injected between identity check and replacement", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const source = '{"version":2,"preferences":{"enabled":false,"activation":"hold"}}';
    const intervening = '{"version":2,"preferences":{"enabled":true,"activation":"hold"}}';
    await writeFile(join(directory, "voice.json"), source);
    let settings!: VoiceSettings;
    settings = new VoiceSettings(directory, "en", () => {
      writeFileSync(settings.file, intervening);
    });
    expect(() => settings.save(defaults)).toThrow("changed during save");
    expect(await readFile(settings.file, "utf8")).toBe(intervening);
    expect(settings.settingsReadOnly).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("does not start a fresh profile over an interrupted replacement", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    await writeFile(join(directory, "voice.json.abcdef.conflict"), "{}");
    const settings = new VoiceSettings(directory, "en");
    expect(settings.settingsReadOnly).toBe(true);
    expect(() => settings.save(defaults)).toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("exports an exclusive disabled v1-compatible sibling", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const settings = new VoiceSettings(directory, "en");
    settings.roots = ["/models"];
    settings.forgotten = ["old-model"];
    settings.preferences = {
      ...defaults,
      enabled: true,
      preloadModel: true,
      activation: "toggle",
      activationAcknowledged: true,
    };
    settings.exportDisabledV1();
    const exportedPath = join(directory, "voice.json.v1-disabled");
    const {
      activation: _activation,
      dictationEnabled: _dictationEnabled,
      preloadModel: _preloadModel,
      ...v1Defaults
    } = defaults;
    expect(JSON.parse(await readFile(exportedPath, "utf8"))).toEqual({
      version: 1,
      preferences: { ...v1Defaults, enabled: false },
      roots: ["/models"],
      forgotten: ["old-model"],
    });
    expect(() => settings.exportDisabledV1()).toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("detects a file replaced after loading and accepts the activation fields", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const settings = new VoiceSettings(directory, "en");
    await writeFile(settings.file, '{"version":4,"preferences":{}}');
    expect(() => settings.save(defaults)).toThrow("changed on disk");
    expect(parsePreferences({ activation: "hold", activationAcknowledged: false })).toEqual({
      activation: "hold",
      activationAcknowledged: false,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("searches other bigbud builds' models before the Hugging Face cache", async () => {
  const directory = await mkdtemp(join(tmpdir(), "voice-preferences-"));
  try {
    const sibling = join(directory, "bigbud-beta", "voice");
    const roots = new VoiceSettings(directory, "en", undefined, [sibling]).discoveryRoots();
    const index = roots.indexOf(join(sibling, "models"));
    expect(index).toBeGreaterThanOrEqual(0);
    // With no user folders, only the Hugging Face hub cache follows.
    expect(roots.slice(index + 1)).toHaveLength(1);
    expect(new VoiceSettings(directory, "en").discoveryRoots()).not.toContain(
      join(sibling, "models"),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
