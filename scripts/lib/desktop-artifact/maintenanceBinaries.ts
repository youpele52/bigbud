import { join } from "node:path";

import { Effect } from "effect";

import { findDesktopWorkspaceAgentTarget } from "../workspace-agent-target.ts";
import { nativeReleaseBuildPlan } from "../native-release-build.ts";
export { verifyMaintenanceBinaryEvidence } from "../maintenance-binary-evidence.ts";
import { verifyNativeWorkerHandshake } from "../native-worker-smoke.ts";
import { runNativeReleaseBuild, stageVerifiedNativeBinary } from "./nativeBinaryStaging.ts";
import { BuildScriptError, type BuildArch, type BuildPlatform } from "./shared.ts";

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
    for (const name of ["bigbud-maintenance", "bigbud-delivery"] as const) {
      const plan = yield* Effect.try({
        try: () => maintenanceBinaryBuildPlan({ ...input, name }),
        catch: (cause) => new BuildScriptError({ message: `Unsupported ${name} target`, cause }),
      });
      if (!input.skipBuild) {
        yield* runNativeReleaseBuild({ ...input, cargoArgs: plan.cargoArgs, label: name });
      }

      const destination = packagedMaintenanceBinaryPath(input.stageServerDir, name, input.platform);
      yield* stageVerifiedNativeBinary({
        source: plan.source,
        destination,
        label: name,
        platform: input.platform,
        target: plan.target,
      });
      if (plan.native) {
        yield* Effect.try({
          try: () => verifyNativeWorkerHandshake(destination, name),
          catch: (cause) =>
            new BuildScriptError({ message: `${name} artifact verification failed`, cause }),
        });
      }
    }
  },
);
