import {
  cuaDriverRetiresOnLoss,
  cuaDriverRuntimeProfileEnvironment,
} from "@bigbud/shared/cua-driver/runtimeProfile";

import type { CuaDriverCompatibility } from "./cuaDriver.compatibility";

/**
 * Backend env that binds every client to the daemon's verified release
 * profile: the release version only (never policy bytes or command
 * overrides) and forced handshake validation for any unreviewed MCP surface.
 */
export function cuaDriverDaemonProfileEnvironment(
  compatibility: CuaDriverCompatibility,
): Record<string, string> {
  return {
    ...(compatibility.profile.strictMcp ? { BIGBUD_CUA_VALIDATE_MCP: "1" } : {}),
    ...cuaDriverRuntimeProfileEnvironment(compatibility.profile),
  };
}

/** See `cuaDriverRetiresOnLoss`: a candidate daemon is never respawned after it exits. */
export function cuaDriverDaemonRetiresOnLoss(compatibility: CuaDriverCompatibility): boolean {
  return cuaDriverRetiresOnLoss(compatibility.profile);
}
