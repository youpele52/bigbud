import { join } from "node:path";

import { Effect } from "effect";

import { verifyMaintenanceBinaryEvidence } from "../maintenance-binary-evidence.ts";
import { nativeReleaseBuildPlan } from "../native-release-build.ts";
import { findDesktopWorkspaceAgentTarget } from "../workspace-agent-target.ts";
import {
  assertStagedNativeBinary,
  runNativeReleaseBuild,
  stageVerifiedNativeBinary,
} from "./nativeBinaryStaging.ts";
import { BuildScriptError, type BuildArch, type BuildPlatform } from "./shared.ts";

/**
 * Provider sandbox launchers ship only for Linux and Windows; macOS uses Seatbelt and stages
 * nothing. The desktop hands the staged path to the backend (`BIGBUD_*_SANDBOX_BINARY`).
 */
const PROVIDER_SANDBOX_LAUNCHERS = {
  linux: { packageName: "bigbud-linux-sandbox", binaryName: "bigbud-linux-sandbox" },
  win: { packageName: "bigbud-windows-sandbox", binaryName: "bigbud-windows-sandbox.exe" },
} as const;

export function providerSandboxLauncher(platform: typeof BuildPlatform.Type) {
  return platform === "mac" ? undefined : PROVIDER_SANDBOX_LAUNCHERS[platform];
}

export function packagedProviderSandboxPath(
  serverDir: string,
  platform: typeof BuildPlatform.Type,
): string | undefined {
  const launcher = providerSandboxLauncher(platform);
  return launcher && join(serverDir, "provider-sandbox", "bin", launcher.binaryName);
}

export function providerSandboxBuildPlan(input: {
  readonly repoRoot: string;
  readonly platform: typeof BuildPlatform.Type;
  readonly arch: typeof BuildArch.Type;
  readonly hostPlatform?: NodeJS.Platform;
  readonly hostArch?: string;
}) {
  const launcher = providerSandboxLauncher(input.platform);
  if (!launcher) return undefined;
  const target = findDesktopWorkspaceAgentTarget(input.platform, input.arch);
  if (!target) {
    throw new Error(`Unsupported provider sandbox target: ${input.platform}/${input.arch}`);
  }
  const native =
    target.platform === (input.hostPlatform ?? process.platform) &&
    target.arch === (input.hostArch ?? process.arch);
  const plan = nativeReleaseBuildPlan({ repoRoot: input.repoRoot, ...launcher, target, native });
  return { target, launcher, ...plan };
}

export const stagePackagedProviderSandbox = Effect.fn("stagePackagedProviderSandbox")(
  function* (input: {
    readonly repoRoot: string;
    readonly stageServerDir: string;
    readonly platform: typeof BuildPlatform.Type;
    readonly arch: typeof BuildArch.Type;
    readonly skipBuild: boolean;
    readonly verbose: boolean;
  }) {
    const plan = yield* Effect.try({
      try: () => providerSandboxBuildPlan(input),
      catch: (cause) =>
        new BuildScriptError({ message: "Unsupported provider sandbox target", cause }),
    });
    const destination = packagedProviderSandboxPath(input.stageServerDir, input.platform);
    if (!plan || !destination) return undefined;
    const label = plan.launcher.packageName;
    if (!input.skipBuild) {
      yield* runNativeReleaseBuild({ ...input, cargoArgs: plan.cargoArgs, label });
    }
    yield* stageVerifiedNativeBinary({
      source: plan.source,
      destination,
      label,
      platform: input.platform,
      target: plan.target,
    });
    return destination;
  },
);

/** Verifies the launcher inside an unpacked Linux artifact root (`<root>/resources/server/...`). */
export const assertLinuxPackagedProviderSandbox = Effect.fn("assertLinuxPackagedProviderSandbox")(
  function* (artifactRoot: string, label: string) {
    const binaryPath = packagedProviderSandboxPath(`${artifactRoot}/resources/server`, "linux")!;
    const target = findDesktopWorkspaceAgentTarget("linux", "x64")!;
    yield* assertStagedNativeBinary(binaryPath, `${label} (provider sandbox)`, "linux", target);
    yield* Effect.try({
      try: () => verifyMaintenanceBinaryEvidence(binaryPath),
      catch: (cause) =>
        new BuildScriptError({ message: `${label}: invalid provider sandbox evidence`, cause }),
    });
  },
);
