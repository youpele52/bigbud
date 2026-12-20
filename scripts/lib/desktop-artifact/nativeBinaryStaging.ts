import { accessSync, constants } from "node:fs";

import { Effect, FileSystem, Path } from "effect";
import { ChildProcess } from "effect/process";

import {
  maintenanceBinaryFileEvidence,
  verifyMaintenanceBinaryEvidence,
  writeMaintenanceBinaryEvidence,
} from "../maintenance-binary-evidence.ts";
import {
  assertNativeArtifactTarget,
  type WorkspaceAgentTarget,
} from "../workspace-agent-target.ts";
import {
  BuildScriptError,
  commandOutputOptions,
  runCommand,
  type BuildPlatform,
} from "./shared.ts";

/** Runs one planned `cargo build --locked --release` from the repository root. */
export const runNativeReleaseBuild = Effect.fn("runNativeReleaseBuild")(function* (input: {
  readonly repoRoot: string;
  readonly cargoArgs: readonly string[];
  readonly label: string;
  readonly verbose: boolean;
}) {
  yield* Effect.log(`[desktop-artifact] Building native ${input.label} binary...`);
  yield* runCommand(
    ChildProcess.make("cargo", [...input.cargoArgs], {
      cwd: input.repoRoot,
      ...commandOutputOptions(input.verbose),
    }),
  );
});

/** Fails unless `binaryPath` is an executable file built for `target`. */
export function assertStagedNativeBinary(
  binaryPath: string,
  label: string,
  platform: typeof BuildPlatform.Type,
  target: WorkspaceAgentTarget,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(binaryPath))) {
      return yield* new BuildScriptError({ message: `${label}: missing ${binaryPath}` });
    }
    const stat = yield* fs.stat(binaryPath);
    if (stat.type !== "File") {
      return yield* new BuildScriptError({ message: `${label}: not a file: ${binaryPath}` });
    }
    if (platform !== "win") {
      yield* Effect.try({
        try: () => accessSync(binaryPath, constants.X_OK),
        catch: (cause) => new BuildScriptError({ message: `${label}: not executable`, cause }),
      });
    }
    yield* Effect.try({
      try: () => assertNativeArtifactTarget(binaryPath, target, label),
      catch: (cause) => new BuildScriptError({ message: `${label}: wrong target`, cause }),
    });
  });
}

/**
 * Copies a Cargo release binary into the staged app, proves the staged bytes match the build
 * output, and writes plus re-verifies its size/SHA-256 `artifact-manifest.json` beside it.
 */
export const stageVerifiedNativeBinary = Effect.fn("stageVerifiedNativeBinary")(function* (input: {
  readonly source: string;
  readonly destination: string;
  readonly label: string;
  readonly platform: typeof BuildPlatform.Type;
  readonly target: WorkspaceAgentTarget;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { source, destination, label, platform, target } = input;
  yield* assertStagedNativeBinary(source, label, platform, target);
  const sourceEvidence = yield* Effect.try({
    try: () => maintenanceBinaryFileEvidence(source),
    catch: (cause) => new BuildScriptError({ message: `${label} source integrity failed`, cause }),
  });
  yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
  yield* fs.copyFile(source, destination);
  if (platform !== "win") yield* fs.chmod(destination, 0o755);
  yield* assertStagedNativeBinary(destination, label, platform, target);
  yield* Effect.try({
    try: () => {
      const stagedEvidence = maintenanceBinaryFileEvidence(destination);
      if (
        stagedEvidence.sizeBytes !== sourceEvidence.sizeBytes ||
        stagedEvidence.sha256 !== sourceEvidence.sha256
      ) {
        throw new Error("Staged binary bytes differ from the Cargo build output.");
      }
    },
    catch: (cause) => new BuildScriptError({ message: `${label} staging integrity failed`, cause }),
  });
  yield* Effect.try({
    try: () => writeMaintenanceBinaryEvidence(destination, target.rustTarget),
    catch: (cause) =>
      new BuildScriptError({ message: `${label} evidence generation failed`, cause }),
  });
  yield* Effect.try({
    try: () => verifyMaintenanceBinaryEvidence(destination),
    catch: (cause) =>
      new BuildScriptError({ message: `${label} artifact verification failed`, cause }),
  });
});
