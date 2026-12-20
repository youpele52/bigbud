import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  assertLinuxPackagedProviderSandbox,
  packagedProviderSandboxPath,
  providerSandboxBuildPlan,
  stagePackagedProviderSandbox,
} from "./sandboxLauncher.ts";
import { desktopArtifactCliRuntimeLayer } from "./shared.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "bigbud-provider-sandbox-test-"));
  roots.push(root);
  return root;
}

function elfX64Fixture() {
  const bytes = Buffer.alloc(64);
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2]);
  bytes.writeUInt16LE(0x3e, 18);
  return bytes;
}

type StageInput = Parameters<typeof stagePackagedProviderSandbox>[0];

const stage = (input: StageInput) =>
  Effect.runPromise(
    stagePackagedProviderSandbox(input).pipe(
      Effect.provide(desktopArtifactCliRuntimeLayer),
      Effect.scoped,
    ),
  );
const verify = (root: string) =>
  Effect.runPromise(
    assertLinuxPackagedProviderSandbox(root, "verify").pipe(
      Effect.provide(desktopArtifactCliRuntimeLayer),
      Effect.scoped,
    ),
  );

describe("provider sandbox launcher staging", () => {
  it("stages per-platform launchers under provider-sandbox/bin and nothing on macOS", () => {
    expect(packagedProviderSandboxPath("/stage/server", "linux")).toBe(
      "/stage/server/provider-sandbox/bin/bigbud-linux-sandbox",
    );
    expect(packagedProviderSandboxPath("/stage/server", "win")).toBe(
      join("/stage/server", "provider-sandbox", "bin", "bigbud-windows-sandbox.exe"),
    );
    expect(packagedProviderSandboxPath("/stage/server", "mac")).toBeUndefined();
    expect(providerSandboxBuildPlan({ repoRoot: "/repo", platform: "mac", arch: "arm64" })).toBe(
      undefined,
    );
  });

  it("uses the supervisor's locked release build and target handling", () => {
    const linux = providerSandboxBuildPlan({
      repoRoot: "/repo",
      platform: "linux",
      arch: "x64",
      hostPlatform: "linux",
      hostArch: "x64",
    })!;
    expect(linux.cargoArgs).toEqual([
      "build",
      "--locked",
      "--release",
      "--package",
      "bigbud-linux-sandbox",
    ]);
    expect(linux.source).toBe(join("/repo", "target", "release", "bigbud-linux-sandbox"));

    const windows = providerSandboxBuildPlan({
      repoRoot: "/repo",
      platform: "win",
      arch: "arm64",
      hostPlatform: "win32",
      hostArch: "x64",
    })!;
    expect(windows.cargoArgs).toEqual([
      "build",
      "--locked",
      "--release",
      "--package",
      "bigbud-windows-sandbox",
      "--target",
      "aarch64-pc-windows-msvc",
    ]);
    expect(windows.source).toBe(
      join("/repo", "target", "aarch64-pc-windows-msvc", "release", "bigbud-windows-sandbox.exe"),
    );
  });

  it("returns without staging for a macOS artifact", async () => {
    const root = tempRoot();
    const input = {
      repoRoot: root,
      stageServerDir: join(root, "resources", "server"),
      platform: "mac",
      arch: "arm64",
      skipBuild: true,
      verbose: false,
    } as const;
    await expect(stage(input)).resolves.toBeUndefined();
    expect(existsSync(join(input.stageServerDir, "provider-sandbox"))).toBe(false);
  });

  it("copies the verified Linux launcher with evidence the artifact check accepts", async () => {
    const root = tempRoot();
    const input = {
      repoRoot: root,
      stageServerDir: join(root, "resources", "server"),
      platform: "linux",
      arch: "x64",
      skipBuild: true,
      verbose: false,
    } as const;
    await expect(stage(input)).rejects.toThrow(/bigbud-linux-sandbox: missing/);

    const plan = providerSandboxBuildPlan(input)!;
    mkdirSync(dirname(plan.source), { recursive: true });
    const bytes = elfX64Fixture();
    writeFileSync(plan.source, bytes);
    chmodSync(plan.source, 0o755);
    const staged = await stage(input);
    expect(staged).toBe(packagedProviderSandboxPath(input.stageServerDir, "linux"));
    expect(readFileSync(staged!)).toEqual(bytes);
    const manifest = JSON.parse(
      readFileSync(join(dirname(staged!), "artifact-manifest.json"), "utf8"),
    );
    expect(manifest).toMatchObject({
      binary: "bigbud-linux-sandbox",
      targetTriple: "x86_64-unknown-linux-gnu",
      sizeBytes: bytes.length,
    });

    await expect(verify(root)).resolves.toBeUndefined();
    writeFileSync(staged!, Buffer.concat([bytes, Buffer.from("tampered")]));
    await expect(verify(root)).rejects.toThrow(/invalid provider sandbox evidence/);
  });
});
