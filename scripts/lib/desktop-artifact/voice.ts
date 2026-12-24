import { lstatSync } from "node:fs";
import { join, dirname } from "node:path";
import { Effect, FileSystem } from "effect";
import { ChildProcess } from "effect/process";
import { nativeReleaseBuildPlan } from "../native-release-build.ts";
import {
  assertWorkspaceAgentArtifactTarget,
  findDesktopWorkspaceAgentTarget,
} from "../workspace-agent-target.ts";
import {
  BuildScriptError,
  commandOutputOptions,
  runCommand,
  type BuildArch,
  type BuildPlatform,
} from "./shared.ts";

function assertRegularVoiceSource(path: string) {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error(`Voice source is not a regular file: ${path}`);
}

function existingPathInfo(path: string) {
  try {
    return lstatSync(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
}

function assertSafeVoiceDirectory(path: string) {
  const info = existingPathInfo(path);
  if (info && (info.isSymbolicLink() || !info.isDirectory()))
    throw new Error(`Voice staging directory is not a real directory: ${path}`);
}

function assertSafeVoiceDestination(path: string) {
  const info = existingPathInfo(path);
  if (info && (info.isSymbolicLink() || !info.isFile() || info.nlink > 1))
    throw new Error(`Voice destination is not an unlinked regular file: ${path}`);
}

export const stageVoice = Effect.fn("stageVoice")(function* (input: {
  repoRoot: string;
  stageServerDir: string;
  platform: typeof BuildPlatform.Type;
  arch: typeof BuildArch.Type;
  skipBuild: boolean;
  verbose: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const target = findDesktopWorkspaceAgentTarget(input.platform, input.arch);
  if (!target) return yield* new BuildScriptError({ message: "Unsupported voice target" });
  const binaryName = input.platform === "win" ? "bigbud-voice.exe" : "bigbud-voice";
  const native = target.platform === process.platform && target.arch === process.arch;
  const plan = nativeReleaseBuildPlan({
    repoRoot: input.repoRoot,
    packageName: "bigbud-voice",
    binaryName,
    target,
    native,
  });
  const destination = join(input.stageServerDir, "voice", "bin");
  const run = (cmd: string, args: string[]) =>
    runCommand(
      ChildProcess.make(cmd, args, { cwd: input.repoRoot, ...commandOutputOptions(input.verbose) }),
    );
  const binaries = [binaryName];
  if (!input.skipBuild) yield* run("cargo", [...plan.cargoArgs, ...voiceBuildTargets]);
  if (input.platform === "mac") {
    for (const helper of ["target", "speech"] as const) {
      const name = `bigbud-voice-${helper}`;
      binaries.push(name);
      if (!input.skipBuild)
        yield* run("swiftc", voiceTargetArgs(input.arch, join(dirname(plan.source), name), helper));
    }
  } else {
    binaries.push(input.platform === "win" ? "bigbud-voice-target.exe" : "bigbud-voice-target");
    if (!input.skipBuild) {
      if (!native)
        return yield* new BuildScriptError({
          message: "Build the native voice target on its destination architecture",
        });
      for (const args of voiceNativeBuildArgs(dirname(plan.source))) yield* run("cmake", args);
    }
  }
  const voiceDirectory = join(input.stageServerDir, "voice");
  yield* Effect.try({
    try: () => assertSafeVoiceDirectory(voiceDirectory),
    catch: (cause) =>
      new BuildScriptError({ message: `Unsafe voice directory: ${voiceDirectory}`, cause }),
  });
  yield* Effect.try({
    try: () => assertSafeVoiceDirectory(destination),
    catch: (cause) =>
      new BuildScriptError({ message: `Unsafe voice directory: ${destination}`, cause }),
  });
  yield* fs.makeDirectory(destination, { recursive: true });
  for (const name of binaries) {
    const source = join(dirname(plan.source), name);
    const file = join(destination, name);
    yield* Effect.try({
      try: () => assertRegularVoiceSource(source),
      catch: (cause) =>
        new BuildScriptError({ message: `Invalid voice source binary: ${source}`, cause }),
    });
    yield* Effect.try({
      try: () => assertSafeVoiceDestination(file),
      catch: (cause) =>
        new BuildScriptError({ message: `Unsafe voice destination: ${file}`, cause }),
    });
    yield* fs.copyFile(source, file);
    if (input.platform !== "win") yield* fs.chmod(file, 0o755);
    yield* Effect.try({
      try: () => assertWorkspaceAgentArtifactTarget(file, target),
      catch: (cause) => new BuildScriptError({ message: "Invalid staged voice binary", cause }),
    });
  }
  if ((yield* fs.readDirectory(voiceDirectory)).some((name) => name !== "bin"))
    return yield* new BuildScriptError({ message: "Unexpected files in voice staging root" });
  const staged = yield* fs.readDirectory(destination);
  if (staged.some((name) => !binaries.includes(name)))
    return yield* new BuildScriptError({
      message: "Unexpected files staged alongside voice executables",
    });
});
export const voiceBuildTargets = ["--bin", "bigbud-voice", "--example", "voice_delivery"];

export function voiceNativeBuildArgs(output: string) {
  const build = join(output, "voice-target-build");
  return [
    ["-S", "apps/desktop/native", "-B", build, "-DCMAKE_BUILD_TYPE=Release"],
    ["--build", build, "--config", "Release"],
    ["--install", build, "--config", "Release", "--prefix", output],
  ];
}
export function voiceTargetArgs(arch: string, output: string, helper: "speech" | "target") {
  return [
    "-O",
    "-target",
    `${arch === "arm64" ? "arm64" : "x86_64"}-apple-macosx12.0`,
    ...(helper === "target"
      ? [
          "-import-objc-header",
          "apps/desktop/native/voiceDelivery.h",
          "apps/desktop/native/voiceTarget.swift",
          "apps/desktop/native/voiceTarget.pasteboard.swift",
          join(dirname(output), "examples", "libvoice_delivery.a"),
        ]
      : ["apps/desktop/native/voiceSpeech.swift"]),
    "-o",
    output,
  ];
}
