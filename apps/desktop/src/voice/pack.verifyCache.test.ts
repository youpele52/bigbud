import { createHash } from "node:crypto";
import { mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyAsset } from "./pack.storage";
import { verifyAssetCached } from "./pack.verifyCache";

vi.mock("./pack.storage", async (original) => {
  const actual = await original<typeof import("./pack.storage")>();
  return { ...actual, verifyAsset: vi.fn(actual.verifyAsset) };
});

const asset = { bytes: 5, sha256: createHash("sha256").update("hello").digest("hex") };
let root: string;
let file: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pack-verify-cache-"));
  file = join(root, "model.onnx");
  await writeFile(file, "hello");
  vi.mocked(verifyAsset).mockClear();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("reuses a result only while the file identity is unchanged", async () => {
  expect(await verifyAssetCached(file, asset)).toBe(true);
  expect(await verifyAssetCached(file, asset)).toBe(true);
  expect(verifyAsset).toHaveBeenCalledTimes(1);
  const later = new Date(Date.now() + 60_000);
  await utimes(file, later, later);
  expect(await verifyAssetCached(file, asset)).toBe(true);
  expect(verifyAsset).toHaveBeenCalledTimes(2);
});

it("re-hashes a same-size rewrite and a replaced file", async () => {
  expect(await verifyAssetCached(file, asset)).toBe(true);
  await writeFile(file, "HELLO");
  expect(await verifyAssetCached(file, asset)).toBe(false);
  const replacement = join(root, "replacement");
  await writeFile(replacement, "hello");
  await rename(replacement, file);
  expect(await verifyAssetCached(file, asset)).toBe(true);
  expect(verifyAsset).toHaveBeenCalledTimes(3);
});

it("never turns a cached failure into a success", async () => {
  await writeFile(file, "HELLO");
  expect(await verifyAssetCached(file, asset)).toBe(false);
  expect(await verifyAssetCached(file, asset)).toBe(false);
  expect(verifyAsset).toHaveBeenCalledTimes(1);
  // A different expected checksum is a separate entry.
  const upper = { bytes: 5, sha256: createHash("sha256").update("HELLO").digest("hex") };
  expect(await verifyAssetCached(file, upper)).toBe(true);
  expect(verifyAsset).toHaveBeenCalledTimes(2);
});
