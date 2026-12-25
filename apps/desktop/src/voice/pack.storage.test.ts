import { createHash } from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { downloadReserve } from "./storage";
import { packFiles, runtimeArchive } from "./pack.manifest";
import { downloadAsset, installPack, removePack, verifyPack } from "./pack.storage";

vi.mock("./pack.manifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pack.manifest")>();
  const small = (file: typeof actual.runtimeArchive) => ({
    ...file,
    bytes: 5,
    sha256: createHash("sha256").update("hello").digest("hex"),
  });
  return {
    packFiles: {
      kokoro: actual.packFiles.kokoro.map(small),
      kitten: actual.packFiles.kitten.map(small),
      "kitten-micro": actual.packFiles["kitten-micro"].map(small),
      "kitten-mini": actual.packFiles["kitten-mini"].map(small),
      "kokoro-full": actual.packFiles["kokoro-full"].map(small),
      pocket: actual.packFiles.pocket.map(small),
    },
    runtimeArchive: small(actual.runtimeArchive),
  };
});
const disk = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  statfs: disk,
}));
const request = vi.fn<typeof fetch>();
let root: string;
const run = (
  signal = new AbortController().signal,
  progress: (received: number) => void = () => {},
) => installPack(root, "kitten", signal, progress);
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pack-storage-"));
  vi.stubGlobal("fetch", request);
  request.mockImplementation(async () => new Response("hello"));
  disk.mockResolvedValue({ bavail: 1_000_000_000, bsize: 1 });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  request.mockReset();
  disk.mockReset();
  await rm(root, { recursive: true, force: true });
});

it.each(["kitten-micro", "kitten-mini"] as const)(
  "repairs a staged shared lexicon for %s",
  async (id) => {
    const stage = join(root, `.${id}.installing`);
    await mkdir(stage, { mode: 0o700 });
    await writeFile(join(stage, "lexicon.txt"), "bad");
    await installPack(root, id, new AbortController().signal, vi.fn());
    expect(await verifyPack(root, id)).toBe(true);
    await removePack(root, id);
    expect(await verifyPack(root, id)).toBe(false);
  },
);

it("installs every pinned Pocket file and removes them again", async () => {
  await installPack(root, "pocket", new AbortController().signal, vi.fn());
  expect(await readdir(join(root, "pocket"))).toHaveLength(9);
  expect(await verifyPack(root, "pocket")).toBe(true);
  await removePack(root, "pocket");
  expect(await readdir(root)).toEqual([]);
});

it("activates only a complete verified directory and verifies cached files offline", async () => {
  const progress = vi.fn();
  request.mockImplementation(async () => {
    expect(await readdir(root)).not.toContain("kitten");
    return new Response("hello");
  });
  await run(undefined, progress);
  expect(progress).toHaveBeenLastCalledWith(20);
  expect(await verifyPack(root, "kitten")).toBe(true);
  await run();
  expect(request).toHaveBeenCalledTimes(4);
  await writeFile(join(root, "kitten", "voices.bin"), "other");
  expect(await verifyPack(root, "kitten")).toBe(false);
  await expect(run()).rejects.toThrow();
  await removePack(root, "kitten");
  expect(await readdir(root)).toEqual([]);
});

it("resumes interrupted files by digest and range without repeating verified assets", async () => {
  request.mockResolvedValueOnce(new Response("hello")).mockResolvedValueOnce(new Response("he"));
  await expect(run()).rejects.toThrow("Incomplete");
  expect(await verifyPack(root, "kitten")).toBe(false);
  request.mockResolvedValueOnce(
    new Response("llo", { status: 206, headers: { "content-range": "bytes 2-4/5" } }),
  );
  await run();
  expect(request.mock.calls[2]?.[1]?.headers).toMatchObject({ range: "bytes=2-" });
  expect(request).toHaveBeenCalledTimes(5);
  expect(await verifyPack(root, "kitten")).toBe(true);
});

it("does not publish after cancellation and removes only owned staging files", async () => {
  const controller = new AbortController();
  await expect(run(controller.signal, () => controller.abort())).rejects.toThrow();
  expect(await verifyPack(root, "kitten")).toBe(false);
  await writeFile(join(root, "other"), "keep");
  await removePack(root, "kitten");
  expect(await readdir(root)).toEqual(["other"]);
});

it("rejects concurrent mutation during install", async () => {
  const pending = run();
  await expect(removePack(root, "kitten")).rejects.toThrow("busy");
  await expect(run()).rejects.toThrow("busy");
  await pending;
});

it.each(["wrong", "longer"])(
  "rejects incorrect bytes and allows a clean retry: %s",
  async (body) => {
    request.mockResolvedValueOnce(new Response(body));
    await expect(run()).rejects.toThrow();
    expect(await verifyPack(root, "kitten")).toBe(false);
    await run();
    expect(await verifyPack(root, "kitten")).toBe(true);
  },
);

it("rejects exhausted disk before fetching", async () => {
  disk.mockResolvedValue({ bavail: 0, bsize: 1 });
  await expect(run()).rejects.toThrow("disk space");
  expect(request).not.toHaveBeenCalled();
});

it("never accepts or removes unowned entries or linked files", async () => {
  await run();
  const unknown = join(root, "kitten", "unexpected.onnx");
  await writeFile(unknown, "keep");
  expect(await verifyPack(root, "kitten")).toBe(false);
  await expect(removePack(root, "kitten")).rejects.toThrow();
  expect(await readFile(unknown, "utf8")).toBe("keep");
  await rm(unknown);
  const outside = join(root, "outside");
  await link(join(root, "kitten", "voices.bin"), outside);
  expect(await verifyPack(root, "kitten")).toBe(false);
  await expect(removePack(root, "kitten")).rejects.toThrow();
  expect(await readFile(outside, "utf8")).toBe("hello");
});

it.skipIf(process.platform === "win32")("does not follow a linked staging directory", async () => {
  const outside = join(root, "outside");
  await mkdir(outside);
  await symlink(outside, join(root, ".kitten.installing"));
  await expect(run()).rejects.toThrow();
  await expect(removePack(root, "kitten")).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it("accepts only pinned assets, not arbitrary URLs, filenames, hashes or pack IDs", async () => {
  for (const change of [
    { name: "../bad" },
    { url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/other" },
    { sha256: "b".repeat(64) },
  ]) {
    await expect(
      downloadAsset(root, { ...runtimeArchive, ...change }, new AbortController().signal, vi.fn()),
    ).rejects.toThrow();
  }
  await expect(removePack(root, "../other" as "kitten")).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it.each(["kokoro", "kokoro-full"] as const)(
  "refuses the Kitten dictionary in the %s pack",
  async (id) => {
    const dictionary = packFiles[id].at(-1)! as { url: string };
    const { url } = dictionary;
    dictionary.url = packFiles.kitten.at(-1)!.url;
    try {
      await expect(removePack(root, id)).rejects.toThrow("Invalid lexicon");
    } finally {
      dictionary.url = url;
    }
    await removePack(root, id);
  },
);

it("permits GitHub release assets only for the pinned lexicon and runtime", async () => {
  const release = "https://release-assets.githubusercontent.com/asset";
  const signal = new AbortController().signal;
  for (const file of [packFiles.kitten.at(-1)!, runtimeArchive]) {
    request.mockResolvedValueOnce(redirect(release));
    await downloadAsset(root, file, signal, vi.fn());
    expect(await readFile(join(root, file.name), "utf8")).toBe("hello");
  }
  request.mockResolvedValueOnce(redirect(release));
  await expect(downloadAsset(root, packFiles.kokoro[0]!, signal, vi.fn())).rejects.toThrow(
    "Untrusted",
  );
});

it("blocks redirection to lookalike or cross-provider hosts", async () => {
  for (const url of [
    "https://release-assets.githubusercontent.com.invalid/file",
    "https://huggingface.co/file",
    "http://release-assets.githubusercontent.com/file",
  ]) {
    request.mockResolvedValueOnce(redirect(url));
    await expect(
      downloadAsset(root, runtimeArchive, new AbortController().signal, vi.fn()),
    ).rejects.toThrow("Untrusted");
  }
  expect(request).toHaveBeenCalledTimes(3);
});

it("follows Hugging Face CAS redirects for pinned model files", async () => {
  request.mockResolvedValueOnce(
    redirect("https://cas-bridge.xethub.hf.co/xet-bridge-us/model?signature=value"),
  );
  await installPack(root, "kokoro", new AbortController().signal, vi.fn());
  expect(await verifyPack(root, "kokoro")).toBe(true);
});

it.skipIf(process.platform === "win32")(
  "rejects shared staging directories before any network request",
  async () => {
    const stage = join(root, ".kitten.installing");
    await mkdir(stage, { mode: 0o700 });

    await chmod(stage, 0o755);
    await expect(run()).rejects.toThrow("private");
    expect(request).not.toHaveBeenCalled();
  },
);

it("rechecks the full disk requirement after the server ignores a resumed range", async () => {
  request.mockResolvedValueOnce(new Response("he"));
  await expect(run()).rejects.toThrow("Incomplete");
  disk.mockResolvedValue({ bavail: downloadReserve + 3, bsize: 1 });
  await expect(run()).rejects.toThrow("disk space");
  expect(request.mock.calls[1]?.[1]?.headers).toMatchObject({ range: "bytes=2-" });
  expect(await verifyPack(root, "kitten")).toBe(false);
});

it("replaces corrupt completed staging files only under their owned paths", async () => {
  for (const [stage, file] of [
    [".runtime.installing", runtimeArchive],
    [".kitten.installing", packFiles.kitten[0]!],
  ] as const) {
    const path = join(root, stage);
    await mkdir(path, { mode: 0o700 });
    await writeFile(join(path, file.name), "wrong");
    await downloadAsset(path, file, new AbortController().signal, vi.fn());
    expect(await readFile(join(path, file.name), "utf8")).toBe("hello");
    await writeFile(join(root, file.name), "other");
    await expect(downloadAsset(root, file, new AbortController().signal, vi.fn())).rejects.toThrow(
      "Invalid existing",
    );
    expect(await readFile(join(root, file.name), "utf8")).toBe("other");
  }
  expect(request).toHaveBeenCalledTimes(2);
});
