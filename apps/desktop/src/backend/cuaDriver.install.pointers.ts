import * as FS from "node:fs";

import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { CUA_DRIVER_VERSION, type CuaDriverKnownVersion } from "@bigbud/shared/cua-driver/release";

import { writeFileAtomically } from "./cuaDriver.atomicFile";
import type { resolveManagedVersionPaths } from "./cuaDriver.paths";
import type { ResolvedComputerUseRuntime } from "./cuaDriver.runtime";

export type RuntimePointer = Record<string, unknown>;

/**
 * `active.json` contents. `runtimeVersion` lets runtime selection skip a
 * generation whose Driver version differs from the pin, so a pin flip falls
 * back to the retained `previous.json` generation with no download.
 */
export function activeRuntimePointer(
  versionPaths: Pick<
    ReturnType<typeof resolveManagedVersionPaths>,
    "rootDir" | "binaryPath" | "policyPath"
  >,
  runtimeVersion: CuaDriverKnownVersion = CUA_DRIVER_VERSION,
) {
  return {
    versionPath: versionPaths.rootDir,
    binaryPath: versionPaths.binaryPath,
    policyPath: versionPaths.policyPath,
    policyVersion: cuaDriverReleaseProfile(runtimeVersion).policy.version,
    policySha256: cuaDriverReleaseProfile(runtimeVersion).policy.sha256,
    runtimeVersion,
  };
}

/** Write a pointer atomically, or remove it when the recorded value was "absent". */
export function writePointer(pointerPath: string, pointer: RuntimePointer | null): void {
  if (pointer === null) {
    FS.rmSync(pointerPath, { force: true });
    return;
  }
  writeFileAtomically(pointerPath, JSON.stringify(pointer), 0o600);
}

function releaseOrder(version: string): number[] {
  return version.split(".").map((part) => Number.parseInt(part, 10) || 0);
}

function compareReleasesDescending(left: string, right: string): number {
  const [a, b] = [releaseOrder(left), releaseOrder(right)];
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (b[index] ?? 0) - (a[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

interface RollbackCandidate {
  readonly slot: "active" | "previous";
  readonly pointer: RuntimePointer;
  readonly runtime: ResolvedComputerUseRuntime;
}

/**
 * Choose the rollback generation to keep in `previous.json` before activating
 * `installingVersion`. Only generations that `usable` validated count; nothing is assumed
 * to exist. Preference: a verified other release, newest first (so a verified 0.38.0 beats
 * 0.9.1); else the usable active generation of the same release (repair keeps the last good
 * one); else an unverified other release. `write: false` means `previous.json` already holds
 * the choice, or nothing usable exists and the existing (possibly legacy) data is preserved.
 */
export async function selectRollbackPointer(input: {
  readonly active: RuntimePointer | null;
  readonly previous: RuntimePointer | null;
  readonly installingVersion: string;
  readonly usable: (pointer: RuntimePointer) => Promise<ResolvedComputerUseRuntime | null>;
}): Promise<{ readonly pointer: RuntimePointer | null; readonly write: boolean }> {
  const candidates: RollbackCandidate[] = [];
  for (const [slot, pointer] of [
    ["active", input.active],
    ["previous", input.previous],
  ] as const) {
    if (!pointer) continue;
    const runtime = await input.usable(pointer).catch(() => null);
    if (runtime) candidates.push({ slot, pointer, runtime });
  }
  const verifiedOther = candidates
    .filter(
      (candidate) =>
        candidate.runtime.verifiedVersion !== null &&
        candidate.runtime.verifiedVersion !== input.installingVersion,
    )
    .toSorted((left, right) =>
      compareReleasesDescending(left.runtime.verifiedVersion!, right.runtime.verifiedVersion!),
    );
  const sameActive = candidates.find(
    (candidate) =>
      candidate.slot === "active" && candidate.runtime.version === input.installingVersion,
  );
  const unverifiedOther = candidates.find(
    (candidate) =>
      candidate.runtime.verifiedVersion === null &&
      candidate.runtime.version !== input.installingVersion,
  );
  const chosen = verifiedOther[0] ?? sameActive ?? unverifiedOther ?? null;
  if (!chosen) return { pointer: null, write: false };
  return { pointer: chosen.pointer, write: chosen.slot !== "previous" };
}
