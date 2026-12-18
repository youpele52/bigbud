import {
  makeCuaDriverChildEnvironment,
  cuaDriverStateEnvironment,
} from "@bigbud/shared/cua-driver/childEnvironment";
import { cuaDriverHonoursCursorTheme } from "@bigbud/shared/cua-driver/cursorTheme";
import { cuaDriverHonoursPidFile } from "@bigbud/shared/cua-driver/invocation";
import {
  CUA_DRIVER_REVIEWED_VERSIONS,
  type CuaDriverRuntimeProfile,
} from "@bigbud/shared/cua-driver/runtimeProfile";

import { verifyCuaDriverRuntime } from "./cuaDriver.identity";
import { runCommand } from "./cuaDriver.process";

export interface CuaDriverCompatibility {
  readonly version: string;
  readonly honoursPidFile: boolean;
  /** Cosmetic: when false the Driver keeps its default cursor. */
  readonly honoursCursorTheme: boolean;
  /** Release profile selected from verified identity; decides policy and tool inventory. */
  readonly profile: CuaDriverRuntimeProfile;
}

/**
 * Probe unfamiliar releases instead of inferring CLI capabilities from their version.
 * Only `CUA_DRIVER_REVIEWED_VERSIONS` use the reviewed tables; everything else, including a
 * binary that merely reports the 0.76.3 candidate's version, is probed.
 * `expectedVersion` comes from install metadata (bundled pin or managed pointer), never
 * from the binary; `null` keeps the runtime on the strict legacy path.
 */
export async function inspectCuaDriverCompatibility(
  binaryPath: string,
  policyPath: string | undefined,
  stateHome: string,
  expectedVersion: string | null = null,
): Promise<CuaDriverCompatibility> {
  const { manifest, profile } = await verifyCuaDriverRuntime({
    binaryPath,
    policyPath: policyPath ?? null,
    expectedVersion,
    stateHome,
    timeoutMs: 2_000,
  });
  const version = manifest.binary_version;
  if (CUA_DRIVER_REVIEWED_VERSIONS.has(version)) {
    return {
      version,
      honoursPidFile: cuaDriverHonoursPidFile(version),
      honoursCursorTheme: cuaDriverHonoursCursorTheme(version),
      profile,
    };
  }
  const result = await runCommand(
    binaryPath,
    ["serve", "--help"],
    makeCuaDriverChildEnvironment(process.env, cuaDriverStateEnvironment(stateHome)),
    2_000,
  );
  if (result.code !== 0) {
    throw new Error(result.stderr || "Could not inspect cua-driver embedded serve capabilities.");
  }
  const flags = new Set(`${result.stdout}\n${result.stderr}`.match(/--[a-z][a-z-]*/g) ?? []);
  for (const flag of ["--embedded", "--socket", "--host-bundle-id", "--pid-file"]) {
    if (!flags.has(flag))
      throw new Error(`cua-driver does not advertise required serve flag ${flag}.`);
  }
  // Unreviewed releases keep the default cursor until native evidence exists (cosmetic only).
  return { version, honoursPidFile: true, honoursCursorTheme: false, profile };
}
