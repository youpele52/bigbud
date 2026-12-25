import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReadbackState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultReadback } from "./preferences.readback";
import { VoicePacks } from "./pack.controller";
import { runtimeArchive } from "./pack.manifest";
import { installPack, verifyPack, removePack, preparePack } from "./pack.storage";
import { installRuntime, verifyRuntime, removeRuntime } from "./pack.runtime";

vi.mock("./pack.storage", () => ({
  installPack: vi.fn(),
  preparePack: vi.fn(),
  verifyPack: vi.fn(),
  removePack: vi.fn(),
}));
vi.mock("./pack.runtime", () => ({
  installRuntime: vi.fn(),
  verifyRuntime: vi.fn(),
  removeRuntime: vi.fn(),
}));
let root: string;
let view: ReadbackState;
let controller: VoicePacks;
const install = { type: "readback-pack-install", pack: "kokoro" } as const;
const remove = { type: "readback-pack-remove", pack: "kokoro" } as const;
const valid = () => true;
beforeEach(async () => {
  vi.resetAllMocks();
  root = await mkdtemp(join(tmpdir(), "pack-controls-"));
  view = {
    ...defaultReadback,
    voices: [{ id: "system", name: "System", language: "en" }],
    status: "idle",
  };
  vi.mocked(verifyRuntime).mockResolvedValue(false);
  vi.mocked(verifyPack).mockResolvedValue(false);
  controller = new VoicePacks(root, view, vi.fn(), async () => {});
  await controller.ready();
});
afterEach(async () => {
  controller.close();
  await rm(root, { recursive: true, force: true });
});
it("offers only pinned packs without installing or selecting one", async () => {
  expect(view.packs?.length).toBeLessThanOrEqual(10);
  expect(view.packs?.filter((p) => p.recommended).map((p) => p.id)).toEqual(["kokoro", "kitten"]);
  expect(installRuntime).not.toHaveBeenCalled();
  await expect(controller.command(install, () => false)).rejects.toThrow();
  await expect(controller.command({ ...install, pack: "other" as never }, valid)).rejects.toThrow();
  expect(installPack).not.toHaveBeenCalled();
});
it("adds verified speaker choices without overriding the system default", async () => {
  vi.mocked(verifyRuntime).mockResolvedValue(true);
  vi.mocked(verifyPack).mockImplementation(async (_, id) => id === "kokoro");
  await controller.command(install, valid);
  expect(view.voices).toHaveLength(55);
  expect(view.voices.at(-1)?.id).toBe("neural:kokoro:53");
  expect(view.voice).toBeNull();
  expect(view.packDownload).toBeUndefined();
  expect(view.packs?.[1]?.bytes).toBe(33954515);
  view.voice = "neural:kokoro:0";
  await controller.command(remove, valid);
  expect(removePack).not.toHaveBeenCalled();
  expect(view.packError).toMatch(/Choose another voice first/);
  view.voice = null;
  await mkdir(join(root, "kitten"));
  await controller.command(remove, valid);
  expect(removeRuntime).not.toHaveBeenCalled();
  await rm(join(root, "kitten"), { recursive: true });
  await controller.command(remove, valid);
  expect(removeRuntime).toHaveBeenCalledOnce();
});
it("names the Pocket voices and marks their fixed speed and credit", async () => {
  vi.mocked(verifyRuntime).mockResolvedValue(true);
  vi.mocked(verifyPack).mockImplementation(async (_, id) => id === "pocket");
  await controller.command({ ...install, pack: "pocket" }, valid);
  expect(view.voices.slice(-2)).toMatchObject([
    { id: "neural:pocket:0", name: "Pocket TTS · Alba" },
    { id: "neural:pocket:1", name: "Pocket TTS · Peter" },
  ]);
  expect(view.packs?.filter((pack) => pack.fixedRate || pack.credit).map((p) => p.id)).toEqual([
    "pocket",
  ]);
});
it("says another bigbud build may hold the files when removal fails", async () => {
  await mkdir(join(root, "kokoro"));
  vi.mocked(removePack).mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }));
  await controller.command(remove, valid);
  expect(view.packError).toMatch(/Another bigbud build may be using it/);
  expect(view.packError).not.toMatch(/Choose another voice/);
});
it("cancels the matching install and never starts a second concurrent transfer", async () => {
  vi.mocked(installRuntime).mockImplementation(
    async (_, signal) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancelled"))),
      ),
  );
  const pending = controller.command(install, valid);
  await vi.waitFor(() => expect(view.packDownload?.id).toBe("kokoro"));
  await expect(controller.command(install, valid)).rejects.toThrow("busy");
  await controller.command({ type: "readback-pack-cancel", pack: "kokoro" }, valid);
  await pending;
  expect(installPack).not.toHaveBeenCalled();
  expect(view.packError).toBeNull();
  expect(view.packDownload).toBeUndefined();
});

it("offers cleanup for incomplete or damaged local content after restart", async () => {
  controller.close();
  await mkdir(join(root, "kokoro"));
  await mkdir(join(root, ".kitten.installing"));
  controller = new VoicePacks(root, view, vi.fn(), async () => {});
  await controller.ready();
  expect(view.packs?.[0]).toMatchObject({ damaged: true, installed: false });
  expect(view.packs?.[1]).toMatchObject({ partial: true, installed: false });
  expect(view.voices).toHaveLength(1);
  await controller.command(remove, valid);
  expect(removePack).toHaveBeenCalledWith(root, "kokoro");
});
it("holds removal until idle inference has exited and fences shutdown", async () => {
  controller.close();
  let release!: () => void;
  const unloading = new Promise<void>((resolve) => {
    release = resolve;
  });
  controller = new VoicePacks(root, view, vi.fn(), () => unloading);
  await controller.ready();
  const pending = controller.command(remove, valid);
  await vi.waitFor(() => expect(controller.mutating).toBe(true));
  expect(removePack).not.toHaveBeenCalled();
  controller.close();
  release();
  await pending;
  expect(removePack).not.toHaveBeenCalled();
  expect(controller.mutating).toBe(false);
});

it("repairs only the shared runtime for intact managed models", async () => {
  await mkdir(join(root, "kokoro"));
  await mkdir(join(root, "runtime"));
  vi.mocked(verifyPack).mockImplementation(async (_, id) => id === "kokoro");
  await controller.rescan(() => {});
  expect(view.packs?.[0]).toMatchObject({
    installed: false,
    damaged: false,
    runtimeOnly: true,
    bytes: runtimeArchive.bytes,
  });
  vi.mocked(installRuntime).mockImplementation(async () => {
    expect(controller.mutating).toBe(true);
    vi.mocked(verifyRuntime).mockResolvedValue(true);
  });
  await controller.command(install, valid);
  expect(preparePack).not.toHaveBeenCalled();
  expect(installPack).not.toHaveBeenCalled();
  expect(view.packs?.[0]?.installed).toBe(true);
  expect(view.runtimeRemovable).toBe(false);
  await controller.command({ type: "readback-pack-clear-runtime" }, valid);
  expect(removeRuntime).not.toHaveBeenCalled();
});

it("probes once per verified refresh and withholds speakers without blaming intact models", async () => {
  controller.close();
  vi.mocked(verifyPack).mockResolvedValue(true);
  const probe = vi.fn(async () => false);
  controller = new VoicePacks(
    root,
    view,
    vi.fn(),
    async () => {},
    {},
    () => [],
    probe,
  );
  await controller.ready();
  expect(probe).not.toHaveBeenCalled();
  vi.mocked(verifyRuntime).mockResolvedValue(true);
  await controller.rescan(() => {});
  expect(probe).toHaveBeenCalledOnce();
  expect(view.packError).toBe("Voice runtime could not start on this computer.");
  expect(view.voices).toHaveLength(1);
  expect(view.packs?.every((p) => !p.installed && !p.damaged)).toBe(true);
  probe.mockResolvedValue(true);
  await controller.command({ type: "readback-pack-refresh" }, valid);
  expect(installRuntime).not.toHaveBeenCalled();
  expect(view.packError).toBeNull();
  expect(view.voices).toHaveLength(135);
  expect(view.voices.at(-1)?.id).toBe("neural:pocket:1");
});

it("fences orphan runtime cleanup during playback", async () => {
  await mkdir(join(root, "runtime"));
  vi.mocked(verifyRuntime).mockResolvedValue(true);
  await controller.rescan(() => {});
  expect(view.runtimeRemovable).toBe(true);
  view.status = "speaking";
  const clear = { type: "readback-pack-clear-runtime" } as const;
  await expect(controller.command(clear, valid)).rejects.toThrow("busy");
  expect(removeRuntime).not.toHaveBeenCalled();
  view.status = "idle";
  await controller.command(clear, valid);
  expect(removeRuntime).toHaveBeenCalledWith(root);
});
