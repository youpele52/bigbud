import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";

import {
  verifyMaintenanceBinaryEvidence,
  writeMaintenanceBinaryEvidence,
} from "../../../scripts/lib/maintenance-binary-evidence.ts";
import {
  nativeReleaseBuildPlan,
  resolveServerNativeTarget,
} from "../../../scripts/lib/native-release-build.ts";
import { assertNativeArtifactTarget } from "../../../scripts/lib/workspace-agent-target.ts";
import {
  verifyNativeWorkerHandshake,
  type NativeWorkerName,
} from "../../../scripts/lib/native-worker-smoke.ts";

const workerNames: readonly NativeWorkerName[] = ["bigbud-maintenance", "bigbud-delivery"];

function binaryName(name: NativeWorkerName, platform: NodeJS.Platform): string {
  return `${name}${platform === "win32" ? ".exe" : ""}`;
}

export function serverMaintenanceWorkerPath(
  serverDir: string,
  name: NativeWorkerName,
  platform: NodeJS.Platform,
): string {
  const directory = name === "bigbud-maintenance" ? "maintenance" : "delivery";
  return join(serverDir, "dist", directory, "bin", binaryName(name, platform));
}

function assertWorkerArtifact(
  path: string,
  name: NativeWorkerName,
  target: ReturnType<typeof resolveServerNativeTarget>["target"],
): void {
  if (!lstatSync(path).isFile()) throw new Error(`${name} artifact is not a regular file: ${path}`);
  if (target.platform !== "win32") accessSync(path, constants.X_OK);
  assertNativeArtifactTarget(path, target, name);
  const evidence = verifyMaintenanceBinaryEvidence(path);
  if (evidence.targetTriple !== target.rustTarget) {
    throw new Error(`${name} artifact manifest target does not match ${target.rustTarget}`);
  }
}

export function stageHostServerMaintenanceWorkers(
  repoRoot: string,
  serverDir: string,
  environment: NodeJS.ProcessEnv = process.env,
): void {
  const { target, native } = resolveServerNativeTarget(environment);
  for (const name of workerNames) {
    const plan = nativeReleaseBuildPlan({
      repoRoot,
      packageName: name,
      binaryName: binaryName(name, target.platform),
      target,
      native,
    });
    const build = spawnSync("cargo", plan.cargoArgs, {
      cwd: repoRoot,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    if (build.status !== 0) throw new Error(`Failed to build the native ${name} worker.`);

    const source = plan.source;
    if (!statSync(source).isFile())
      throw new Error(`Missing native ${name} build output: ${source}`);
    assertNativeArtifactTarget(source, target, name);
    const destination = serverMaintenanceWorkerPath(serverDir, name, target.platform);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
    if (target.platform !== "win32") chmodSync(destination, 0o755);
    writeMaintenanceBinaryEvidence(destination, target.rustTarget);
    assertWorkerArtifact(destination, name, target);
    if (native) verifyNativeWorkerHandshake(destination, name);
  }
}

export function assertCompleteStandaloneMaintenanceWorkers(
  serverDir: string,
  environment: NodeJS.ProcessEnv = process.env,
): void {
  const { target } = resolveServerNativeTarget(environment);
  for (const name of workerNames) {
    const path = serverMaintenanceWorkerPath(serverDir, name, target.platform);
    assertWorkerArtifact(path, name, target);
    if (target.platform === process.platform && target.arch === process.arch) {
      verifyNativeWorkerHandshake(path, name);
    }
  }
}
