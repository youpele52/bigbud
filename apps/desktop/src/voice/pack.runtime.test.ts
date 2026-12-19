import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  runtimeArchive,
  runtimeFiles,
  voiceRuntimeFor,
  runtimeMemberDirectory,
} from "./pack.manifest";
import { installRuntime, verifyRuntime, removeRuntime } from "./pack.runtime";
import { downloadReserve } from "./storage";

const mocks = vi.hoisted(() => ({ disk: vi.fn(), extract: vi.fn(), removed: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: mocks.extract }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    statfs: mocks.disk,
    rmdir: async (path: string) => {
      await actual.rmdir(path);
      mocks.removed();
    },
  };
});
vi.mock("./pack.manifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pack.manifest")>();
  const tiny = { bytes: 5, sha256: createHash("sha256").update("hello").digest("hex") };
  return {
    ...actual,
    runtimeFiles: actual.runtimeFiles.map((file) => ({ ...file, ...tiny })),
    runtimeArchive: { ...actual.runtimeArchive, ...tiny },
  };
});
const request = vi.fn<typeof fetch>();
let root: string;
const run = (signal = new AbortController().signal) => installRuntime(root, signal, vi.fn());
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pack-runtime-"));
  vi.stubGlobal("fetch", request);
  request.mockImplementation(async () => new Response("hello"));
  mocks.disk.mockResolvedValue({ bavail: 1_000_000_000, bsize: 1 });
  mocks.extract.mockImplementation((_file, _args, _options, done) =>
    done(null, { stdout: Buffer.from("hello") }),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("reserves space for all expanded libraries before extraction", async () => {
  mocks.disk.mockResolvedValue({ bavail: downloadReserve + runtimeArchive.bytes, bsize: 1 });
  await expect(run()).rejects.toThrow("disk space for voice runtime");
  expect(mocks.extract).not.toHaveBeenCalled();
  expect(await verifyRuntime(root)).toBe(false);
  mocks.disk.mockResolvedValue({ bavail: 1_000_000_000, bsize: 1 });
  await run();
  expect(request).toHaveBeenCalledOnce();
  expect(await verifyRuntime(root)).toBe(true);
});

it("cancels after clearing a corrupt runtime and recovers offline without backups", async () => {
  const target = join(root, "runtime");
  await mkdir(target, { mode: 0o700 });
  for (const file of runtimeFiles) await writeFile(join(target, file.name), "wrong");
  const controller = new AbortController();
  mocks.removed.mockImplementationOnce(() => controller.abort());
  await expect(run(controller.signal)).rejects.toThrow();
  expect(await readdir(root)).toEqual([".runtime.installing"]);
  await run();
  expect(await verifyRuntime(root)).toBe(true);
  expect(await readdir(root)).toEqual(["runtime"]);
  expect(request).toHaveBeenCalledOnce();
  expect(mocks.extract).toHaveBeenCalledTimes(runtimeFiles.length);
});

it.each([
  ["darwin", "arm64", "osx-arm64-shared-lib", "libonnxruntime.dylib"],
  ["darwin", "x64", "osx-x64-shared-lib", "libonnxruntime.dylib"],
  ["linux", "x64", "linux-x64-shared-lib", "libonnxruntime.so"],
  ["win32", "x64", "win-x64-shared-MT-Release-lib", "onnxruntime.dll"],
] as const)("pins %s %s CPU members", (platform, arch, build, library) => {
  const runtime = voiceRuntimeFor(platform, arch)!;
  const stem = `sherpa-onnx-v2.0.4-${build}`;
  expect(runtime.archive.url).toBe(
    `https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/${stem}.tar.bz2`,
  );
  expect(runtime.memberDirectory).toBe(`${stem}/lib`);
  expect(runtime.files.map((file) => file.name).toSorted()).toEqual([
    library,
    library.replace("onnxruntime", "sherpa-onnx-c-api"),
  ]);
  for (const file of [...runtime.files, runtime.archive]) {
    expect(file.bytes).toBeGreaterThan(0);
    expect(file.sha256).toMatch(/^[a-f0-9]{64}$/);
  }
});

it("does not fall back to another architecture", () => {
  expect(voiceRuntimeFor("linux", "arm64")).toBeUndefined();
  expect(voiceRuntimeFor("win32", "ia32")).toBeUndefined();
});

it("rejects unexpected stdout before writing any library", async () => {
  mocks.extract.mockImplementationOnce((_file, _args, _options, done) =>
    done(null, { stdout: Buffer.from("wrong") }),
  );
  await expect(run()).rejects.toThrow("Invalid runtime");
  const stage = join(root, ".runtime.installing");
  expect(await readdir(stage)).toEqual([runtimeArchive.name]);
  expect(mocks.extract.mock.calls[0]?.[1]).toEqual([
    "-xOf",
    join(stage, runtimeArchive.name),
    `${runtimeMemberDirectory}/${runtimeFiles[0]!.name}`,
  ]);
});

it("cleans only pinned runtime staging and leaves model directories alone", async () => {
  const stage = join(root, ".runtime.installing");
  await mkdir(stage, { mode: 0o700 });
  await mkdir(join(root, "kitten"), { mode: 0o700 });
  const partial = `.${runtimeArchive.name}.${runtimeArchive.sha256}.partial`;
  await writeFile(join(stage, partial), "part");
  await writeFile(join(stage, "other"), "unowned");
  await expect(removeRuntime(root)).rejects.toThrow("Unexpected runtime entry");
  expect(await readdir(stage)).toContain(partial);
  await rm(join(stage, "other"));
  await removeRuntime(root);
  expect(await readdir(root)).toEqual(["kitten"]);
});
