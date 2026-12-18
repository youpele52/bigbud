import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  resolveMaintenanceBinary,
  distributionWorkerAllowed,
  verifyPackagedMaintenanceBinary,
} from "./nativePaths.ts";

const originalPackaged = process.env.BIGBUD_DESKTOP_PACKAGED;
const originalPath = process.env.PATH;
const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "maintenance-native-paths-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  if (originalPackaged === undefined) delete process.env.BIGBUD_DESKTOP_PACKAGED;
  else process.env.BIGBUD_DESKTOP_PACKAGED = originalPackaged;
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("resolveMaintenanceBinary", () => {
  it("requires desktop ownership, development mode and active IPC for a dist maintenance worker", () => {
    expect(distributionWorkerAllowed("bigbud-maintenance", true, "0", true)).toBe(true);
    expect(distributionWorkerAllowed("bigbud-maintenance", false, "0", true)).toBe(false);
    expect(distributionWorkerAllowed("bigbud-maintenance", true, undefined, true)).toBe(false);
    expect(distributionWorkerAllowed("bigbud-maintenance", true, "1", true)).toBe(false);
    expect(distributionWorkerAllowed("bigbud-maintenance", true, "0", false)).toBe(false);
    expect(distributionWorkerAllowed("bigbud-maintenance", false, undefined, false)).toBe(false);
    expect(distributionWorkerAllowed("bigbud-delivery", false, undefined, false)).toBe(true);
  });

  it("returns null for a missing packaged sidecar without searching PATH", async () => {
    const pathDirectory = await temporaryDirectory();
    const fakePathBinary = join(pathDirectory, "bigbud-maintenance");
    await writeFile(fakePathBinary, "not an approved sidecar");
    process.env.BIGBUD_DESKTOP_PACKAGED = "1";
    process.env.PATH = pathDirectory;

    await expect(resolveMaintenanceBinary("bigbud-maintenance")).resolves.toBeNull();
  });

  it("verifies packaged digests and requires a platform signature after signing", async () => {
    const directory = await temporaryDirectory();
    const binary = join(directory, "bigbud-maintenance");
    const bytes = Buffer.from("staged binary");
    await writeFile(binary, bytes);
    await writeFile(
      join(directory, "artifact-manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        binary: "bigbud-maintenance",
        targetTriple: process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin",
        sizeBytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }),
    );
    await expect(verifyPackagedMaintenanceBinary(binary, "darwin")).resolves.toBe(true);
    await expect(
      verifyPackagedMaintenanceBinary(
        binary,
        "darwin",
        undefined,
        process.arch === "arm64" ? "x64" : "arm64",
      ),
    ).resolves.toBe(false);
    await writeFile(binary, "code-signed bytes differ from staged bytes");
    const verifySignature = vi.fn(async () => true);
    await expect(verifyPackagedMaintenanceBinary(binary, "darwin", verifySignature)).resolves.toBe(
      true,
    );
    expect(verifySignature).toHaveBeenCalledWith(binary, "darwin");
    await expect(verifyPackagedMaintenanceBinary(binary, "linux")).resolves.toBe(false);
  });

  it("does not search the current project for a development binary", async () => {
    const project = await temporaryDirectory();
    await mkdir(join(project, "target", "debug"), { recursive: true });
    await writeFile(join(project, "target", "debug", "bigbud-delivery"), "untrusted");
    process.env.BIGBUD_DESKTOP_PACKAGED = "0";

    const resolved = await resolveMaintenanceBinary("bigbud-delivery");
    expect(resolved).not.toBe(join(project, "target", "debug", "bigbud-delivery"));
    expect(resolved?.includes("/dist/delivery/bin/") ?? false).toBe(false);
  });
});
