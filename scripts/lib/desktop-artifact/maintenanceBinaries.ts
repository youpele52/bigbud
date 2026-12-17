import { accessSync, constants } from "node:fs";
import { join } from "node:path";

import { Effect, FileSystem, Path } from "effect";
import { ChildProcess } from "effect/unstable/process";

import {
  assertNativeArtifactTarget,
  findDesktopWorkspaceAgentTarget,
  type WorkspaceAgentTarget,
} from "../workspace-agent-target.ts";
import { nativeReleaseBuildPlan } from "../native-release-build.ts";
import {
  maintenanceBinaryFileEvidence,
  verifyMaintenanceBinaryEvidence,
  writeMaintenanceBinaryEvidence,
} from "../maintenance-binary-evidence.ts";
export { verifyMaintenanceBinaryEvidence } from "../maintenance-binary-evidence.ts";
import { verifyNativeWorkerHandshake } from "../native-worker-smoke.ts";
import {
  BuildScriptError,
  commandOutputOptions,
  runCommand,
  type BuildArch,
  type BuildPlatform,
} from "./shared.ts";

export type MaintenanceBinaryName = "bigbud-maintenance" | "bigbud-delivery";

const BINARY_CONFIG: Record<
  MaintenanceBinaryName,
  { readonly packageName: string; readonly cargoBinaryName: string }
> = {
  "bigbud-maintenance": {
    packageName: "bigbud-maintenance",
    cargoBinaryName: "bigbud-maintenance",
  },
  "bigbud-delivery": {
    packageName: "bigbud-delivery",
    cargoBinaryName: "bigbud-delivery",
  },
};

export function maintenanceBinaryFileName(
  name: MaintenanceBinaryName,
  platform: typeof BuildPlatform.Type,
): string {
  return `${name}${platform === "win" ? ".exe" : ""}`;
}

export function packagedMaintenanceBinaryPath(
  serverDir: string,
  name: MaintenanceBinaryName,
  platform: typeof BuildPlatform.Type,
): string {
  const directory = name === "bigbud-maintenance" ? "maintenance" : "delivery";
  return join(serverDir, directory, "bin", maintenanceBinaryFileName(name, platform));
}

export function maintenanceBinaryBuildPlan(input: {
  readonly repoRoot: string;
  readonly name: MaintenanceBinaryName;
  readonly platform: typeof BuildPlatform.Type;
  readonly arch: typeof BuildArch.Type;
  readonly hostPlatform?: NodeJS.Platform;
  readonly hostArch?: string;
}) {
  const target = findDesktopWorkspaceAgentTarget(input.platform, input.arch);
  if (!target) {
    throw new Error(`Unsupported ${input.name} target: ${input.platform}/${input.arch}`);
  }
  const native =
    target.platform === (input.hostPlatform ?? process.platform) &&
    target.arch === (input.hostArch ?? process.arch);
  const plan = nativeReleaseBuildPlan({
    repoRoot: input.repoRoot,
    packageName: BINARY_CONFIG[input.name].packageName,
    binaryName: `${BINARY_CONFIG[input.name].cargoBinaryName}${
      input.platform === "win" ? ".exe" : ""
    }`,
    target,
    native,
  });
  return { target, native, ...plan };
}

export const stagePackagedMaintenanceBinaries = Effect.fn("stagePackagedMaintenanceBinaries")(
  function* (input: {
    readonly repoRoot: string;
    readonly stageServerDir: string;
    readonly platform: typeof BuildPlatform.Type;
    readonly arch: typeof BuildArch.Type;
    readonly skipBuild: boolean;
    readonly verbose: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    for (const name of ["bigbud-maintenance", "bigbud-delivery"] as const) {
      const plan = yield* Effect.try({
        try: () => maintenanceBinaryBuildPlan({ ...input, name }),
        catch: (cause) => new BuildScriptError({ message: `Unsupported ${name} target`, cause }),
      });
      if (!input.skipBuild) {
        yield* Effect.log(`[desktop-artifact] Building native ${name} binary...`);
        yield* runCommand(
          ChildProcess.make("cargo", plan.cargoArgs, {
            cwd: input.repoRoot,
            ...commandOutputOptions(input.verbose),
          }),
        );
      }

      const destination = packagedMaintenanceBinaryPath(input.stageServerDir, name, input.platform);
      yield* assertMaintenanceBinary(plan.source, name, input.platform, plan.target);
      const sourceEvidence = yield* Effect.try({
        try: () => maintenanceBinaryFileEvidence(plan.source),
        catch: (cause) =>
          new BuildScriptError({ message: `${name} source integrity failed`, cause }),
      });
      yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
      yield* fs.copyFile(plan.source, destination);
      if (input.platform !== "win") yield* fs.chmod(destination, 0o755);
      yield* assertMaintenanceBinary(destination, name, input.platform, plan.target);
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
        catch: (cause) =>
          new BuildScriptError({ message: `${name} staging integrity failed`, cause }),
      });
      yield* Effect.try({
        try: () => writeMaintenanceBinaryEvidence(destination, plan.target.rustTarget),
        catch: (cause) =>
          new BuildScriptError({ message: `${name} evidence generation failed`, cause }),
      });
      yield* Effect.try({
        try: () => {
          verifyMaintenanceBinaryEvidence(destination);
          if (plan.native) verifyNativeWorkerHandshake(destination, name);
        },
        catch: (cause) =>
          new BuildScriptError({ message: `${name} artifact verification failed`, cause }),
      });
    }
  },
);

function assertMaintenanceBinary(
  binaryPath: string,
  name: MaintenanceBinaryName,
  platform: typeof BuildPlatform.Type,
  target: WorkspaceAgentTarget,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(binaryPath))) {
      return yield* new BuildScriptError({ message: `${name}: missing ${binaryPath}` });
    }
    const stat = yield* fs.stat(binaryPath);
    if (stat.type !== "File") {
      return yield* new BuildScriptError({ message: `${name}: not a file: ${binaryPath}` });
    }
    if (platform !== "win") {
      yield* Effect.try({
        try: () => accessSync(binaryPath, constants.X_OK),
        catch: (cause) => new BuildScriptError({ message: `${name}: not executable`, cause }),
      });
    }
    yield* Effect.try({
      try: () => {
        assertNativeArtifactTarget(binaryPath, target, name);
      },
      catch: (cause) => new BuildScriptError({ message: `${name}: wrong target`, cause }),
    });
  });
}
