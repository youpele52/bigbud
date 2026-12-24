import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect } from "vitest";
import { VoiceSettings, initialState } from "./preferences";
import { voiceStorage, updateStorage, fitsStorage, downloadReserve } from "./storage";

it("separates managed storage from external files and forgets without deleting", async () => {
  const root = await mkdtemp(join(tmpdir(), "voice-library-"));
  try {
    const settings = new VoiceSettings(root, "en");
    const state = initialState(settings.preferences);
    const fixture = {
      id: "model",
      sha256: "a".repeat(64),
      name: "Test",
      bytes: 12,
      installed: true,
      external: true,
      live: false,
      repository: "test/model",
      license: "test",
      languages: ["en"],
    };
    state.models = [fixture, { ...fixture, id: "managed", external: false }];
    const partial = join(root, `managed.${fixture.sha256}.partial`);
    const existing = join(root, "model.gguf");
    await writeFile(partial, "data");
    await writeFile(existing, "untouched");
    settings.save(state.preferences, [join(root, "first"), join(root, "second")]);
    const info = await voiceStorage(root, settings, state.models);
    const key = info.folders[0]!.id;
    await updateStorage(root, settings, state, "forget-folder", key);
    await expect(updateStorage(root, settings, state, "forget-folder", key)).rejects.toThrow(
      "Unknown folder",
    );
    expect(settings.roots).toEqual([join(root, "second")]);
    expect(info.managedBytes).toBe(16);
    expect(info.partials).toEqual({ managed: 4 });
    const managed = { ...fixture, id: "managed", installed: false, external: false };
    const pair = [managed, { ...managed, id: "speech-detector" }];
    expect(fitsStorage(pair, { ...info, freeBytes: downloadReserve + 19 })).toBe(false);
    expect(fitsStorage(pair, { ...info, freeBytes: downloadReserve + 20 })).toBe(true);
    expect(fitsStorage(state.models, { ...info, freeBytes: 0 })).toBe(true);
    await updateStorage(root, settings, state, "forget", "model");
    expect(new VoiceSettings(root, "en").forgotten).toEqual(["model"]);
    expect(await readFile(existing, "utf8")).toBe("untouched");
    await updateStorage(root, settings, state, "restore", "model");
    expect(settings.forgotten).toEqual([]);
    await expect(updateStorage(root, settings, state, "discard", "../managed")).rejects.toThrow();
    await updateStorage(root, settings, state, "discard", "managed");
    await expect(readFile(partial)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
