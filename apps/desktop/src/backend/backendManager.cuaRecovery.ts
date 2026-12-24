import type { ChildProcess, StdioOptions } from "node:child_process";
import type { Duplex } from "node:stream";

import {
  cuaDriverRetiresOnLoss,
  cuaDriverRuntimeProfileFromEnvironment,
} from "@bigbud/shared/cua-driver/runtimeProfile";

import { attachCuaRecoveryChannel } from "./cuaDriver.recoveryChannel";

/**
 * Child descriptor of the private Cua recovery pipe. Distinct from bootstrap (3), startup status
 * (4), lifecycle hint (5), the other inherited pipes (6, 7), the cleanup channel (8) and IPC (9).
 */
export const CUA_RECOVERY_STDIO_INDEX = 10;

/**
 * Whether this backend launch gets the recovery pipe: only when the desktop handed it a verified
 * daemon whose release retires on loss. Reviewed releases, a failed or retired daemon and the
 * supervised profile get no extra descriptor.
 *
 * macOS only: libuv spawns there with `POSIX_SPAWN_CLOEXEC_DEFAULT`, so providers and terminals
 * the backend starts never inherit fd 10. Elsewhere libuv does not close unlisted inherited
 * descriptors on exec, so those platforms keep the retired fallback. libuv also falls back to
 * fork/exec, which does not close fd 10, for a spawn with `uid` or `gid` options: the backend
 * must never spawn with those while this channel exists.
 */
export function wantsCuaRecoveryChannel(
  environment: NodeJS.ProcessEnv | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "darwin") return false;
  if (!environment?.BIGBUD_CUA_DRIVER_PATH?.trim() || !environment.BIGBUD_CUA_ENDPOINT?.trim())
    return false;
  try {
    return cuaDriverRetiresOnLoss(cuaDriverRuntimeProfileFromEnvironment(environment));
  } catch {
    return false;
  }
}

/** Backend stdio: fds 0–8, IPC at 9 and, only when wanted, the recovery pipe at 10. */
export function backendStdio(captureLogs: boolean, cuaRecovery: boolean): StdioOptions {
  return [
    "ignore",
    captureLogs ? "pipe" : "inherit",
    "pipe",
    "pipe",
    "pipe",
    "pipe",
    "pipe",
    "pipe",
    "pipe",
    "ipc",
    ...(cuaRecovery ? (["pipe"] as const) : []),
  ];
}

/** Attaches the spawned child's recovery pipe; returns the fd to announce, or `null`. */
export function attachCuaRecoveryChannelToBackend(child: ChildProcess): number | null {
  const stream = (child.stdio as ReadonlyArray<unknown>)[CUA_RECOVERY_STDIO_INDEX];
  if (!stream || typeof stream !== "object" || !("write" in stream) || !("on" in stream))
    return null;
  attachCuaRecoveryChannel(stream as Duplex);
  return CUA_RECOVERY_STDIO_INDEX;
}
