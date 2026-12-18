import { Socket } from "node:net";
import type { Duplex } from "node:stream";

import { Effect, Layer } from "effect";
import {
  cuaDriverRetiresOnLoss,
  cuaDriverRuntimeProfileFromEnvironment,
} from "@bigbud/shared/cua-driver/runtimeProfile";

import { ServerConfig } from "../../startup/config.ts";
import {
  makeCuaRecoveryLink,
  type CuaRecoveryHandler,
  type CuaRecoveryLaunch,
  type CuaRecoveryLink,
  type CuaRecoveryLinkOptions,
} from "./CuaDriver.recoveryLink.ts";

/** Only descriptor Electron main announces for the private Cua recovery pipe. */
export const DESKTOP_CUA_RECOVERY_FD = 10;

export const CUA_DRIVER_RECOVERING_MESSAGE =
  "Computer Use is reconnecting to a fresh desktop driver. Try again in a moment.";

/** What the driver needs from the recovery channel; absent channel means the retired fallback. */
export interface CuaRecoveryAccess {
  readonly isAttached: () => boolean;
  readonly activeIncarnation: () => number;
  readonly waitForActivation: (afterIncarnation: number, timeoutMs: number) => Promise<boolean>;
  readonly setHandler: (handler: CuaRecoveryHandler) => void;
}

export interface CuaRecoveryRegistry extends CuaRecoveryAccess {
  /** Attaches the inherited pipe; a non-candidate launch closes it at once (retired fallback). */
  readonly attach: (
    stream: Duplex,
    environment: Readonly<Record<string, string | undefined>>,
    options?: CuaRecoveryLinkOptions,
  ) => (() => void) | null;
}

/** The launch identity the desktop fixed in the backend env, or `null` if it is not a candidate. */
export function cuaRecoveryLaunchFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): CuaRecoveryLaunch | null {
  const endpoint = environment.BIGBUD_CUA_ENDPOINT?.trim();
  const profile = environment.BIGBUD_CUA_RELEASE_PROFILE?.trim();
  const generation = Number(environment.BIGBUD_CUA_RUNTIME_GENERATION?.trim());
  if (!endpoint || !profile || !Number.isSafeInteger(generation) || generation < 1) return null;
  try {
    if (!cuaDriverRetiresOnLoss(cuaDriverRuntimeProfileFromEnvironment(environment))) return null;
  } catch {
    return null;
  }
  return { endpoint, profile, generation };
}

/** One link at a time, delegating to whichever driver registered its handler. */
export function makeCuaRecoveryRegistry(): CuaRecoveryRegistry {
  let link: CuaRecoveryLink | null = null;
  let handler: CuaRecoveryHandler | null = null;
  return {
    isAttached: () => link?.isAttached() ?? false,
    activeIncarnation: () => link?.activeIncarnation() ?? 0,
    waitForActivation: (after, timeoutMs) =>
      link ? link.waitForActivation(after, timeoutMs) : Promise.resolve(false),
    setHandler: (next) => {
      handler = next;
    },
    attach: (stream, environment, options) => {
      const launch = cuaRecoveryLaunchFromEnvironment(environment);
      if (!launch) {
        stream.on("error", () => {});
        stream.destroy();
        return null;
      }
      link?.close();
      const attached = makeCuaRecoveryLink(stream, launch, () => handler, options);
      link = attached;
      return () => {
        attached.close();
        if (link === attached) link = null;
      };
    },
  };
}

/** Process-wide registry for the live driver; tests make their own. */
export const desktopCuaRecovery = makeCuaRecoveryRegistry();

/** Desktop-only: opens the announced fd 10 and never hands it to any other consumer. */
export const DesktopCuaRecoveryChannelLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    if (config.mode !== "desktop" || config.desktopCuaRecoveryFd !== DESKTOP_CUA_RECOVERY_FD)
      return;
    const socket = yield* Effect.try({
      try: () => new Socket({ fd: DESKTOP_CUA_RECOVERY_FD, readable: true, writable: true }),
      catch: () => ({ _tag: "CuaRecoveryDescriptorUnavailable" as const }),
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    if (!socket) return;
    const detach = desktopCuaRecovery.attach(socket, process.env);
    if (detach) yield* Effect.addFinalizer(() => Effect.sync(detach));
  }),
);
