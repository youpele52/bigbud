import {
  type ComputerUseContractProfile,
  selectedComputerUseContractProfile,
} from "@bigbud/shared/computer-use/selection";

import { CUA_DRIVER_DESKTOP_MANAGED_KEY } from "@bigbud/shared/cua-driver/runtimeProfile";

import { startCuaDriverDaemon } from "./cuaDriver.daemon";

/** Legacy-profile backends reach the Driver only through this desktop's daemon. */
const DESKTOP_MANAGED = { [CUA_DRIVER_DESKTOP_MANAGED_KEY]: "1" } as const;

/**
 * Starts the TypeScript-managed compatible Cua daemon for the backend and returns
 * its env. Only under the `legacy` contract profile, which no Driver pin changes: a supervised
 * `v2` profile (explicit cutover only) never starts this runtime and the backend gets no legacy
 * env (v2 fails closed; it never falls back to legacy). Under `legacy` the env always marks
 * the backend desktop-managed, so a failed or retired daemon never falls through to PATH.
 * `profile` is injectable for tests; production uses the constant selection.
 */
export async function resolveComputerUseRuntimeEnv(
  baseDir: string,
  hostBundleId: string,
  profile: ComputerUseContractProfile = selectedComputerUseContractProfile,
): Promise<NodeJS.ProcessEnv> {
  if (profile !== "legacy") {
    console.info(`[desktop] legacy cua-driver not started: ${profile} profile selected`);
    return {};
  }
  try {
    // Startup owns bounded preflight/readiness. Racing it here used to orphan a
    // successful late daemon after the backend had already received an empty env.
    return { ...DESKTOP_MANAGED, ...(await startCuaDriverDaemon(baseDir, hostBundleId)) };
  } catch (error) {
    console.error(`[desktop] cua-driver startup failed; continuing without it: ${String(error)}`);
    return { ...DESKTOP_MANAGED };
  }
}
