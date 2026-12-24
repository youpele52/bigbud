import { findCuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { selectCuaDriverRuntimeProfile } from "@bigbud/shared/cua-driver/runtimeProfile";

import type { CuaDriverCompatibility } from "./cuaDriver.compatibility";

/** A compatibility result as inspection would return it, for daemon tests. */
export function compatibilityFor(
  version: string | null,
  options: { readonly honoursPidFile?: boolean; readonly verified?: boolean } = {},
): CuaDriverCompatibility {
  const reportedVersion = version ?? "";
  const release = options.verified ? findCuaDriverReleaseProfile(reportedVersion) : null;
  if (options.verified && !release) throw new Error(`No release profile for ${reportedVersion}.`);
  const profile = selectCuaDriverRuntimeProfile({
    expectedVersion: release ? release.version : null,
    reportedVersion,
    policySha256: release ? release.policy.sha256 : null,
  });
  const reviewed = reportedVersion === "0.38.0";
  return {
    version: reportedVersion,
    honoursPidFile: options.honoursPidFile ?? reviewed,
    honoursCursorTheme: reviewed,
    profile,
  };
}

/** A resolved runtime whose install metadata names `version`, for daemon tests. */
export function runtimeFor(version: string | null) {
  return { binaryPath: "/cua-driver", version, verifiedVersion: version };
}
