import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  maintenanceBinaryBuildPlan,
  maintenanceBinaryFileName,
  packagedMaintenanceBinaryPath,
  verifyMaintenanceBinaryEvidence,
} from "./maintenanceBinaries.ts";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("desktop maintenance sidecar staging", () => {
  it("uses platform-specific names and isolated server resource paths", () => {
    expect(maintenanceBinaryFileName("bigbud-maintenance", "win")).toBe("bigbud-maintenance.exe");
    expect(maintenanceBinaryFileName("bigbud-delivery", "linux")).toBe("bigbud-delivery");
    expect(packagedMaintenanceBinaryPath("/stage/server", "bigbud-maintenance", "mac")).toBe(
      "/stage/server/maintenance/bin/bigbud-maintenance",
    );
    expect(packagedMaintenanceBinaryPath("/stage/server", "bigbud-delivery", "win")).toBe(
      "/stage/server/delivery/bin/bigbud-delivery.exe",
    );
  });

  it("builds and stages the delivery binary under its canonical name", () => {
    const plan = maintenanceBinaryBuildPlan({
      repoRoot: "/repo",
      name: "bigbud-delivery",
      platform: "mac",
      arch: "x64",
      hostPlatform: "darwin",
      hostArch: "arm64",
    });
    expect(plan.cargoArgs).toEqual([
      "build",
      "--locked",
      "--release",
      "--package",
      "bigbud-delivery",
      "--target",
      "x86_64-apple-darwin",
    ]);
    expect(plan.source).toBe("/repo/target/x86_64-apple-darwin/release/bigbud-delivery");
  });

  it("checks binary size and SHA-256 integrity evidence", () => {
    const directory = mkdtempSync(join(tmpdir(), "maintenance-evidence-"));
    directories.push(directory);
    const binary = join(directory, "bigbud-delivery");
    const bytes = Buffer.from("fixture binary");
    mkdirSync(directory, { recursive: true });
    writeFileSync(binary, bytes);
    writeFileSync(
      join(directory, "artifact-manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        binary: "bigbud-delivery",
        targetTriple: "x86_64-unknown-linux-gnu",
        sizeBytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }),
    );
    expect(() => verifyMaintenanceBinaryEvidence(binary)).not.toThrow();
    writeFileSync(binary, "tampered");
    expect(() => verifyMaintenanceBinaryEvidence(binary)).toThrow(/evidence/);
  });
});
