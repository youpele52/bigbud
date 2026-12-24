import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  darwinNativeSandbox,
  darwinPinnedArch,
  nativeExecutable,
} from "./WorkspaceNativeSandbox.darwin.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A thin 64-bit Mach-O executable header for `cpuType`, outside a separate project. */
function machO(cpuType: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "darwin-pin-")));
  roots.push(root);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(cpuType, 4);
  header.writeUInt32LE(2, 12);
  const file = join(root, "provider");
  writeFileSync(file, header, { mode: 0o755 });
  return { file, project: join(root, "project") };
}

describe("the macOS executable pin", () => {
  it.runIf(process.platform !== "win32")("accepts only the backend's own architecture", () => {
    const arm = machO(0x0100000c);
    const intel = machO(0x01000007);
    expect(nativeExecutable(arm.file, arm.project, "arm64")).toBe(arm.file);
    expect(nativeExecutable(intel.file, intel.project, "x64")).toBe(intel.file);
    // Never an x64 binary under Rosetta on Apple silicon, or the reverse.
    expect(nativeExecutable(intel.file, intel.project, "arm64")).toBeUndefined();
    expect(nativeExecutable(arm.file, arm.project, "x64")).toBeUndefined();
    expect(nativeExecutable(arm.file, arm.project, "ia32")).toBeUndefined();
  });

  it("qualifies Apple silicon and Intel, and refuses any other architecture", () => {
    expect(darwinPinnedArch("arm64")).toBe(true);
    expect(darwinPinnedArch("x64")).toBe(true);
    expect(darwinPinnedArch("ia32")).toBe(false);
    expect(darwinNativeSandbox.isolationSupport("arm64")).toEqual({ supported: true });
    expect(darwinNativeSandbox.isolationSupport("x64")).toEqual({ supported: true });
    expect(darwinNativeSandbox.isolationSupport("ia32")).toMatchObject({
      supported: false,
      reason: "platform-unsupported",
    });
    const runtime = {
      platform: "darwin" as const,
      releaseName: "node",
      versions: { ...process.versions, node: "24.0.0", bun: undefined, electron: undefined },
      env: {},
    } as never;
    expect(
      darwinNativeSandbox.verificationParser({ ...(runtime as object), arch: "x64" } as never),
    ).toBe(true);
    expect(
      darwinNativeSandbox.verificationParser({ ...(runtime as object), arch: "ia32" } as never),
    ).toBe(false);
  });
});
