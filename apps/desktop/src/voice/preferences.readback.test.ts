import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { defaults, VoiceSettings } from "./preferences";
import { parseReadbackPreferences } from "./preferences.readback";

it.each([false, true])(
  "defaults inline speech on without changing the saved block choice (%s)",
  async (includeCode) => {
    const root = await mkdtemp(join(tmpdir(), "voice-inline-"));
    try {
      const fresh = new VoiceSettings(root, "en");
      expect(fresh.readback).toMatchObject({
        includeInlineCode: true,
        includeCode: false,
        includePaths: true,
        includeUrls: true,
      });
      await writeFile(
        fresh.file,
        JSON.stringify({ version: 3, preferences: defaults, readback: { includeCode } }),
      );
      const restored = new VoiceSettings(root, "en");
      expect(restored.readback).toMatchObject({
        includeInlineCode: true,
        includeCode,
        includePaths: true,
        includeUrls: true,
      });
      restored.save(restored.preferences, undefined, undefined, {
        ...restored.readback,
        includeInlineCode: false,
        includePaths: false,
        includeUrls: false,
      });
      expect(new VoiceSettings(root, "en").readback).toMatchObject({
        includeInlineCode: false,
        includePaths: false,
        includeUrls: false,
        includeCode,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("rejects an invalid inline speech preference", () => {
  expect(() => parseReadbackPreferences({ includeInlineCode: "false" })).toThrow();
});
