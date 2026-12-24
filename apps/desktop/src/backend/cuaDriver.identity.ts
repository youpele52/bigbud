import type { CuaDriverManifest } from "@bigbud/shared/cua-driver/manifest";
import {
  assertCuaDriverPolicyDigest,
  selectCuaDriverRuntimeProfile,
  type CuaDriverRuntimeProfile,
} from "@bigbud/shared/cua-driver/runtimeProfile";

import { cuaDriverPolicyDigest, validateCuaDriverRuntime } from "./cuaDriver.manifest";

export interface VerifiedCuaDriverRuntime {
  readonly manifest: CuaDriverManifest;
  readonly profile: CuaDriverRuntimeProfile;
}

/**
 * Bind a runtime to one release profile: the policy bytes are checked against
 * the release its install metadata names before the binary runs, then the
 * manifest's realpath and reported version must agree with it. `expectedVersion`
 * is `null` for runtimes without install metadata, which stay on policy v1.
 */
export async function verifyCuaDriverRuntime(input: {
  readonly binaryPath: string;
  readonly policyPath: string | null;
  readonly expectedVersion: string | null;
  readonly stateHome?: string;
  readonly timeoutMs?: number;
}): Promise<VerifiedCuaDriverRuntime> {
  const policySha256 = input.policyPath ? cuaDriverPolicyDigest(input.policyPath) : null;
  assertCuaDriverPolicyDigest(input.expectedVersion, policySha256);
  const manifest = await validateCuaDriverRuntime(
    input.binaryPath,
    undefined,
    input.stateHome,
    input.timeoutMs,
  );
  const profile = selectCuaDriverRuntimeProfile({
    expectedVersion: input.expectedVersion,
    reportedVersion: manifest.binary_version,
    policySha256,
  });
  return { manifest, profile };
}
