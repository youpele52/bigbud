import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReadbackState } from "@bigbud/contracts/voice";
import { discoverExternal, type PackLocations } from "./pack.external";
import { packFiles, runtimeArchive } from "./pack.manifest";
import { VoicePacks } from "./pack.controller";
import { defaultReadback } from "./preferences.readback";
import { installRuntime, verifyRuntime, removeRuntime } from "./pack.runtime";
vi.mock("./pack.runtime", () => ({
  verifyRuntime: vi.fn(),
  installRuntime: vi.fn(),
  removeRuntime: vi.fn(),
}));
vi.mock("./pack.manifest", async (original) => {
  const actual = await original<typeof import("./pack.manifest")>();
  return {
    ...actual,
    packFiles: {
      ...actual.packFiles,
      kokoro: actual.packFiles.kokoro.map((f) => ({
        name: f.name,
        url: f.url,
        bytes: 3,
        sha256: createHash("sha256").update("abc").digest("hex"),
      })),
    },
  };
});
let root: string;
let source: string;
let managed: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "external-pack-")));
  source = join(root, "outside", "kokoro");
  managed = join(root, "managed");
  await mkdir(source, { recursive: true });
  for (const file of packFiles.kokoro) await writeFile(join(source, file.name), "abc");
});
afterEach(async () => {
  vi.resetAllMocks();
  await rm(root, { recursive: true, force: true });
});
it("only reads exact approved folders and refuses damaged, managed or linked model files", async () => {
  expect(await discoverExternal([root], managed, "kokoro")).toBeUndefined();
  expect(await discoverExternal([source], managed, "kokoro")).toBe(source);
  expect(await discoverExternal([source], source, "kokoro")).toBeUndefined();
  const file = join(source, "tokens.txt");
  await writeFile(file, "xyz");
  expect(await discoverExternal([source], managed, "kokoro")).toBeUndefined();
  if (process.platform !== "win32") {
    await rm(file);
    await symlink(join(source, "voices.bin"), file);
    expect(await discoverExternal([source], managed, "kokoro")).toBeUndefined();
  }
});
it("downloads only the runtime for a verified external model and revokes access when forgotten", async () => {
  const folders = [join(root, "outside")];
  const locations: PackLocations = {};
  const unload = vi.fn(async () => {});
  const view: ReadbackState = { ...defaultReadback, voices: [], status: "idle" };
  vi.mocked(verifyRuntime).mockResolvedValue(false);
  vi.mocked(installRuntime).mockImplementation(async () => {
    vi.mocked(verifyRuntime).mockResolvedValue(true);
  });
  const controller = new VoicePacks(managed, view, vi.fn(), unload, locations, () => folders);
  await controller.ready();
  expect(view.packs?.[0]).toMatchObject({
    installed: false,
    external: true,
    bytes: runtimeArchive.bytes,
  });
  await controller.command({ type: "readback-pack-install", pack: "kokoro" }, () => true);
  expect(locations.kokoro).toBe(source);
  expect(view.voices).toHaveLength(54);
  expect(JSON.stringify(view)).not.toContain(source);
  await expect(
    controller.command({ type: "readback-pack-remove", pack: "kokoro" }, () => true),
  ).rejects.toThrow("read-only");
  await controller.rescan(() => {
    folders.length = 0;
  });
  expect(removeRuntime).toHaveBeenCalledWith(managed);
  expect(locations.kokoro).toBeUndefined();
  expect(view.voices).toHaveLength(0);
  expect(await readFile(join(source, "tokens.txt"), "utf8")).toBe("abc");
  controller.close();
});

it("clears cancelled runtime staging without touching an external model", async () => {
  await mkdir(join(managed, ".runtime.installing"), { recursive: true, mode: 0o700 });
  const view: ReadbackState = { ...defaultReadback, voices: [], status: "idle" };
  vi.mocked(verifyRuntime).mockResolvedValue(false);
  const controller = new VoicePacks(
    managed,
    view,
    vi.fn(),
    async () => {},
    {},
    () => [source],
  );
  await controller.ready();
  expect(view.runtimeRemovable).toBe(true);
  expect(view.packs?.[0]).toMatchObject({ external: true, runtimeOnly: true });
  await controller.command({ type: "readback-pack-clear-runtime" }, () => true);
  expect(removeRuntime).toHaveBeenCalledWith(managed);
  expect(await readFile(join(source, "tokens.txt"), "utf8")).toBe("abc");
  controller.close();
});

it("keeps shared libraries when forgetting the last folder with a managed pack present", async () => {
  const folders = [source];
  await mkdir(join(managed, "kitten"), { recursive: true, mode: 0o700 });
  const view: ReadbackState = { ...defaultReadback, voices: [], status: "idle" };
  vi.mocked(verifyRuntime).mockResolvedValue(true);
  const controller = new VoicePacks(
    managed,
    view,
    vi.fn(),
    async () => {},
    {},
    () => folders,
  );
  await controller.ready();
  await controller.rescan(() => {
    folders.length = 0;
  });
  expect(removeRuntime).not.toHaveBeenCalled();
  controller.close();
});
