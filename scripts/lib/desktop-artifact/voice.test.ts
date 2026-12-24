import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { nativeReleaseBuildPlan } from "../native-release-build.ts";
import { findDesktopWorkspaceAgentTarget } from "../workspace-agent-target.ts";
import { BuildArch, BuildPlatform, desktopArtifactCliRuntimeLayer } from "./shared.ts";
import { stageVoice, voiceBuildTargets, voiceTargetArgs } from "./voice.ts";

function nativeBinary(platform: typeof BuildPlatform.Type, arch: typeof BuildArch.Type) {
  const bytes = Buffer.alloc(platform === "win" ? 128 : 64);
  if (platform === "linux") {
    bytes.set([0x7f, 0x45, 0x4c, 0x46]);
    bytes[4] = 2;
    bytes.writeUInt16LE(arch === "arm64" ? 0xb7 : 0x3e, 18);
  } else if (platform === "mac") {
    bytes.set([0xcf, 0xfa, 0xed, 0xfe]);
    bytes.writeUInt32LE(arch === "arm64" ? 0x0100000c : 0x01000007, 4);
  } else {
    bytes.write("MZ");
    bytes.writeUInt32LE(64, 60);
    bytes.write("PE\0\0", 64);
    bytes.writeUInt16LE(arch === "arm64" ? 0xaa64 : 0x8664, 68);
  }
  return bytes;
}

function binaryNames(platform: typeof BuildPlatform.Type) {
  const extension = platform === "win" ? ".exe" : "";
  return platform === "mac"
    ? ["bigbud-voice", "bigbud-voice-target", "bigbud-voice-speech"]
    : [`bigbud-voice${extension}`, `bigbud-voice-target${extension}`];
}

function fixture(
  root: string,
  platform: typeof BuildPlatform.Type = "linux",
  arch: "arm64" | "x64" = "x64",
) {
  const target = findDesktopWorkspaceAgentTarget(platform, arch)!;
  const names = binaryNames(platform);
  const plan = nativeReleaseBuildPlan({
    repoRoot: root,
    packageName: "bigbud-voice",
    binaryName: names[0]!,
    target,
    native: target.platform === process.platform && target.arch === process.arch,
  });
  mkdirSync(dirname(plan.source), { recursive: true });
  for (const name of names)
    writeFileSync(join(dirname(plan.source), name), nativeBinary(platform, arch));
  return {
    stageServerDir: join(root, "stage", "apps", "server"),
    sourceDir: dirname(plan.source),
  };
}

function stage(
  root: string,
  platform: typeof BuildPlatform.Type = "linux",
  arch: "arm64" | "x64" = "x64",
) {
  return Effect.runPromise(
    stageVoice({
      repoRoot: root,
      stageServerDir: join(root, "stage", "apps", "server"),
      platform,
      arch,
      skipBuild: true,
      verbose: false,
    }).pipe(Effect.provide(desktopArtifactCliRuntimeLayer), Effect.scoped),
  );
}

function withTempRoot<Args extends unknown[]>(run: (root: string, ...args: Args) => Promise<void>) {
  return async (...args: Args) => {
    const root = mkdtempSync(join(tmpdir(), "bigbud-voice-stage-test-"));
    try {
      await run(root, ...args);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
}

describe("desktop voice staging", () => {
  it("links the matching Rust delivery archive only into the paste helper", () => {
    expect(voiceBuildTargets).toEqual(["--bin", "bigbud-voice", "--example", "voice_delivery"]);
    const dir = join("target", "x86_64-apple-darwin", "release");
    const archive = join(dir, "examples", "libvoice_delivery.a");
    expect(voiceTargetArgs("x64", join(dir, "bigbud-voice-target"), "target")).toContain(archive);
    expect(voiceTargetArgs("x64", join(dir, "bigbud-voice-speech"), "speech")).not.toContain(
      archive,
    );
  });
  it.each([
    ["linux", "x64"],
    ["win", "x64"],
    ["mac", "arm64"],
    ["mac", "x64"],
  ] as const)(
    "stages exactly the expected %s %s executable files",
    withTempRoot(async (root, platform, arch) => {
      const { sourceDir, stageServerDir } = fixture(root, platform, arch);
      await stage(root, platform, arch);
      await stage(root, platform, arch);

      const stagedDir = join(stageServerDir, "voice", "bin");
      const names = binaryNames(platform);
      expect(readdirSync(stagedDir).toSorted()).toEqual(names.toSorted());
      for (const name of names) {
        const path = join(stagedDir, name);
        if (platform !== "win") expect(statSync(path).mode & 0o111).not.toBe(0);
        expect(readFileSync(path)).toEqual(readFileSync(join(sourceDir, name)));
      }
    }),
  );

  it(
    "rejects neural assets outside bin",
    withTempRoot(async (root) => {
      const { stageServerDir } = fixture(root);
      mkdirSync(join(stageServerDir, "voice", "packs"), { recursive: true });
      await expect(stage(root)).rejects.toThrow(/Unexpected files in voice staging root/);
    }),
  );

  it(
    "rejects an unexpected file left in the staging directory",
    withTempRoot(async (root) => {
      const { stageServerDir } = fixture(root);
      const stagedDir = join(stageServerDir, "voice", "bin");
      mkdirSync(stagedDir, { recursive: true });
      writeFileSync(join(stagedDir, "unexpected.bin"), "unexpected");

      await expect(stage(root)).rejects.toThrow(
        /Unexpected files staged alongside voice executables/,
      );
    }),
  );

  it(
    "rejects an expected destination symlink without overwriting its target",
    withTempRoot(async (root) => {
      const { stageServerDir } = fixture(root);
      const stagedDir = join(stageServerDir, "voice", "bin");
      const externalFile = join(root, "outside-stage");
      mkdirSync(stagedDir, { recursive: true });
      writeFileSync(externalFile, "preserve this file");
      symlinkSync(externalFile, join(stagedDir, "bigbud-voice"));

      await expect(stage(root)).rejects.toThrow(/Unsafe voice destination/);
      expect(readFileSync(externalFile, "utf8")).toBe("preserve this file");
    }),
  );

  it.each(["voice", "bin"] as const)(
    "rejects a symlinked %s staging directory without touching its target",
    withTempRoot(async (root, component) => {
      const { stageServerDir } = fixture(root);
      const voiceDir = join(stageServerDir, "voice");
      const outsideDir = join(root, "outside-stage");
      const outsideBin = join(outsideDir, "bin");
      const externalFile = join(outsideBin, "bigbud-voice");
      mkdirSync(stageServerDir, { recursive: true });
      mkdirSync(outsideBin, { recursive: true });
      writeFileSync(externalFile, "preserve this file");
      if (component === "voice") symlinkSync(outsideDir, voiceDir, "junction");
      else {
        mkdirSync(voiceDir, { recursive: true });
        symlinkSync(outsideBin, join(voiceDir, "bin"), "junction");
      }

      await expect(stage(root)).rejects.toThrow(/Unsafe voice directory/);
      expect(readFileSync(externalFile, "utf8")).toBe("preserve this file");
    }),
  );

  it(
    "rejects a hard-linked expected destination without overwriting its target",
    withTempRoot(async (root) => {
      const { stageServerDir } = fixture(root);
      const stagedDir = join(stageServerDir, "voice", "bin");
      const externalFile = join(root, "outside-hardlink");
      mkdirSync(stagedDir, { recursive: true });
      writeFileSync(externalFile, "preserve this hard-linked file");
      linkSync(externalFile, join(stagedDir, "bigbud-voice"));

      await expect(stage(root)).rejects.toThrow(/Unsafe voice destination/);
      expect(readFileSync(externalFile, "utf8")).toBe("preserve this hard-linked file");
    }),
  );

  it(
    "rejects an expected source symlink instead of staging its target",
    withTempRoot(async (root) => {
      const { sourceDir } = fixture(root);
      const source = join(sourceDir, "bigbud-voice");
      const externalFile = join(root, "outside-source");
      rmSync(source);
      writeFileSync(externalFile, nativeBinary("linux", "x64"));
      symlinkSync(externalFile, source);

      await expect(stage(root)).rejects.toThrow(/Invalid voice source binary/);
      expect(readdirSync(join(root, "stage", "apps", "server", "voice", "bin"))).toEqual([]);
    }),
  );

  it(
    "rejects a symlink to an extra binary in the staging directory",
    withTempRoot(async (root) => {
      const { stageServerDir } = fixture(root);
      const stagedDir = join(stageServerDir, "voice", "bin");
      const extraBinary = join(root, "extra-voice-tool");
      mkdirSync(stagedDir, { recursive: true });
      writeFileSync(extraBinary, "extra executable");
      symlinkSync(extraBinary, join(stagedDir, "extra-voice-tool"));

      await expect(stage(root)).rejects.toThrow(
        /Unexpected files staged alongside voice executables/,
      );
    }),
  );

  it(
    "rejects a model directory left in the staging directory",
    withTempRoot(async (root) => {
      const { stageServerDir } = fixture(root);
      const modelsDir = join(stageServerDir, "voice", "bin", "models");
      mkdirSync(modelsDir, { recursive: true });
      writeFileSync(join(modelsDir, "model.gguf"), "model fixture");

      await expect(stage(root)).rejects.toThrow(
        /Unexpected files staged alongside voice executables/,
      );
    }),
  );

  it(
    "rejects a binary built for the wrong architecture",
    withTempRoot(async (root) => {
      const { sourceDir } = fixture(root, "linux", "arm64");
      writeFileSync(join(sourceDir, "bigbud-voice"), nativeBinary("linux", "x64"));

      await expect(stage(root, "linux", "arm64")).rejects.toThrow(/Invalid staged voice binary/);
    }),
  );

  it(
    "rejects a native sidecar built for the wrong architecture",
    withTempRoot(async (root) => {
      const { sourceDir } = fixture(root, "linux", "arm64");
      writeFileSync(join(sourceDir, "bigbud-voice-target"), nativeBinary("linux", "x64"));

      await expect(stage(root, "linux", "arm64")).rejects.toThrow(/Invalid staged voice binary/);
    }),
  );

  it(
    "fails when a required native sidecar is missing",
    withTempRoot(async (root) => {
      const { sourceDir } = fixture(root);
      rmSync(join(sourceDir, "bigbud-voice-target"));

      await expect(stage(root)).rejects.toThrow(/bigbud-voice-target/);
    }),
  );
});
