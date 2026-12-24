import { afterEach, expect, it, vi } from "vitest";
import { hasVoiceMemory } from "./worker.memory";

vi.mock("node:os", () => ({ totalmem: () => 8 * 1024 ** 3, freemem: () => 1024 ** 3 }));

afterEach(() => vi.unstubAllGlobals());

it("reserves memory before preloading and counts reclaimable macOS file cache", () => {
  const memory = { free: 128 * 1024, fileBacked: 1024 * 1024 };
  vi.stubGlobal("process", { platform: "darwin", getSystemMemoryInfo: () => memory });
  expect(hasVoiceMemory(512 * 1024 ** 2)).toBe(true);
  expect(hasVoiceMemory(1024 ** 3)).toBe(false);
  memory.fileBacked = 0;
  expect(hasVoiceMemory()).toBe(false);
});

it("uses available OS memory if the Electron memory sample is unavailable", () => {
  vi.stubGlobal("process", { platform: "darwin", getSystemMemoryInfo: () => ({ free: 1024 }) });
  expect(hasVoiceMemory()).toBe(true);
  expect(hasVoiceMemory(1024 ** 3)).toBe(false);
});
