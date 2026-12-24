import { Effect, Layer, Semaphore } from "effect";
import {
  CUA_DRIVER_RETIRED_MESSAGE,
  cuaDriverRetiresOnLoss,
} from "@bigbud/shared/cua-driver/runtimeProfile";

import {
  CuaDriver,
  CuaDriverError,
  type CuaDriverCallResult,
  type CuaDriverShape,
} from "../Services/CuaDriver.ts";
import { toCallResult } from "./CuaDriver.results.ts";
import { requestResponse } from "./CuaDriver.framing.ts";
import { makeCuaDriverCallQueue } from "./CuaDriver.queue.ts";
import { resetCuaDriverDaemon } from "./CuaDriver.reset.ts";
import {
  COMPUTER_USE_STOPPED_BY_USER_MESSAGE,
  ComputerUseAdmission,
} from "../computerUseAdmission.ts";
import { formatCuaDriverHealthReport, type CuaDriverSession } from "./CuaDriver.runtime.ts";
import {
  createSession,
  createSessionFor,
  isSessionAlive,
  launchCuaDriverSocketPath,
  readRuntimeProfile,
  resolveCuaDriverCommand,
  settleSessionWithin,
  stopChild,
} from "./CuaDriver.session.ts";
import {
  CUA_DRIVER_RECOVERING_MESSAGE,
  desktopCuaRecovery,
  type CuaRecoveryAccess,
} from "./CuaDriver.recovery.ts";
import type { CuaRecoveryHandler } from "./CuaDriver.recoveryLink.ts";

const MUTATING_TOOLS = new Set([
  "launch_app",
  "bring_to_front",
  "click",
  "drag",
  "scroll",
  "type_text",
  "press_key",
  "hotkey",
]);
/** Longer than the desktop's whole hand-off budget, so its own failure is reported first. */
const CUA_RECOVERY_WAIT_MS = 25_000;

function toDriverError(cause: unknown, fallback: string): CuaDriverError {
  if (cause instanceof CuaDriverError) {
    return cause;
  }
  if (cause instanceof Error) {
    return new CuaDriverError({ message: cause.message, cause });
  }
  return new CuaDriverError({ message: fallback, cause });
}

const STOP_RESET_FAILED_MESSAGE =
  "The desktop driver did not come back after Stop. bigbud keeps restarting it, and computer use works again once it is back.";

/** Fails an action admitted before a user Stop, before it reaches the driver. */
const requireCurrentAdmission = Effect.gen(function* () {
  const admission = yield* ComputerUseAdmission;
  if (!admission.isCurrent()) {
    return yield* new CuaDriverError({ message: COMPUTER_USE_STOPPED_BY_USER_MESSAGE });
  }
  return admission;
});

export function makeCuaDriver(
  options: { readonly recovery?: CuaRecoveryAccess } = {},
): CuaDriverShape {
  const recovery = options.recovery ?? desktopCuaRecovery;
  let session: CuaDriverSession | null = null;
  let unavailableReason: string | null = null;
  let daemonReset: Promise<void> | null = null;
  let stopInFlight: Promise<void> | null = null;
  /** Replacement endpoint the recovery channel validated and Electron activated. */
  let endpointOverride: string | null = null;
  /** Operation epoch: bumped on every retirement and generation switch. */
  let epoch = 0;
  const calls = makeCuaDriverCallQueue();
  const operationSemaphore = Effect.runSync(Semaphore.make(1));
  const cuaDriverSocketPath = () => endpointOverride ?? launchCuaDriverSocketPath();

  async function callToolViaSession(
    name: string,
    args: Record<string, unknown>,
    isCurrent: () => boolean,
  ): Promise<CuaDriverCallResult> {
    const startedEpoch = epoch;
    const runtimeProfile = readRuntimeProfile();
    if (runtimeProfile.error !== null) throw new Error(runtimeProfile.error);
    if (unavailableReason) throw new Error(unavailableReason);
    const current = () => isCurrent() && epoch === startedEpoch;
    if (!isSessionAlive(session)) {
      session = await createSessionFor(
        runtimeProfile.profile,
        cuaDriverSocketPath(),
        calls,
        current,
      );
    }
    if (!session.availableTools.has(name)) {
      throw new Error(`cua-driver did not advertise tool '${name}'.`);
    }
    if (!isCurrent()) throw new Error(COMPUTER_USE_STOPPED_BY_USER_MESSAGE);
    if (!current()) throw new Error(unavailableReason ?? CUA_DRIVER_RECOVERING_MESSAGE);
    const id = session.nextId;
    session.nextId += 1;
    let result: unknown;
    try {
      result = await calls.abortable(
        requestResponse(session.child, id, "tools/call", { name, arguments: args }),
      );
    } catch (error) {
      if (isSessionAlive(session)) {
        stopChild(session.child);
      }
      session = null;
      if (
        MUTATING_TOOLS.has(name) &&
        error instanceof Error &&
        error.message.includes("timed out")
      ) {
        await resetDaemonAfterUncertainAction(`Tool '${name}' timed out.`);
      }
      throw error;
    }
    // A reply that settles after its generation retired is never reported as current work.
    if (epoch !== startedEpoch) throw new Error(unavailableReason ?? CUA_DRIVER_RECOVERING_MESSAGE);
    return toCallResult(result);
  }

  function retiresOnLoss(): boolean {
    const { profile } = readRuntimeProfile();
    return profile !== null && cuaDriverRetiresOnLoss(profile);
  }

  function resetProxy(): void {
    if (isSessionAlive(session)) stopChild(session.child);
    session = null;
  }

  /**
   * Driven by the private recovery channel. Retirement rejects old work (a Stop already halted
   * its own), a replacement is verified on a throwaway proxy outside the action queue, and new
   * work is admitted only after Electron activates the acknowledged incarnation.
   */
  /** Retirements Electron announced; a failed reset never undoes one it did not cause. */
  let retirements = 0;
  const recoveryHandler: CuaRecoveryHandler = {
    retired: () => {
      retirements += 1;
      epoch += 1;
      if (!stopInFlight) calls.halt(new Error(CUA_DRIVER_RECOVERING_MESSAGE));
      resetProxy();
      unavailableReason = CUA_DRIVER_RECOVERING_MESSAGE;
    },
    verify: async (endpoint, timeoutMs) => {
      const { profile } = readRuntimeProfile();
      if (!profile || !cuaDriverRetiresOnLoss(profile))
        throw new Error("Computer Use recovery is not available for this driver release.");
      const verified = await settleSessionWithin(createSession(profile, endpoint), timeoutMs);
      stopChild(verified.child);
    },
    activated: (endpoint) => {
      endpointOverride = endpoint;
      epoch += 1;
      resetProxy();
      unavailableReason = null;
    },
    failed: () => {
      epoch += 1;
      resetProxy();
      unavailableReason = CUA_DRIVER_RETIRED_MESSAGE;
    },
  };
  recovery.setHandler(recoveryHandler);

  /**
   * Stops the daemon at `socketPath`. A reviewed release waits for its same-endpoint restart.
   * A candidate release is retired: with the private channel the replacement is awaited (bounded)
   * and admitted only after activation; without it, or if the hand-off fails, later calls fail
   * with the retired message until a clean restart.
   */
  async function stopDaemonAndRecover(socketPath: string, reason: string): Promise<void> {
    const retiring = retiresOnLoss();
    const handOff = retiring && recovery.isAttached();
    const after = recovery.activeIncarnation();
    const previousReason = unavailableReason;
    const retirementsBefore = retirements;
    if (handOff) {
      epoch += 1;
      unavailableReason = CUA_DRIVER_RECOVERING_MESSAGE;
    }
    try {
      await resetCuaDriverDaemon({
        command: resolveCuaDriverCommand(),
        socketPath,
        reason,
        awaitRestart: !retiring,
      });
    } catch (error) {
      // Keep a retirement Electron announced meanwhile: the old daemon is gone either way.
      if (
        handOff &&
        retirements === retirementsBefore &&
        unavailableReason === CUA_DRIVER_RECOVERING_MESSAGE
      )
        unavailableReason = previousReason;
      throw error;
    }
    if (!retiring) unavailableReason = null;
    else if (!handOff) unavailableReason = CUA_DRIVER_RETIRED_MESSAGE;
    else if (!(await recovery.waitForActivation(after, CUA_RECOVERY_WAIT_MS)))
      unavailableReason = CUA_DRIVER_RETIRED_MESSAGE;
  }

  /** Concurrent resets (an interrupted tool and a user Stop) share one daemon restart. */
  function resetDaemonAfterUncertainAction(reason: string): Promise<void> {
    daemonReset ??= resetDaemonOnce(reason).finally(() => {
      daemonReset = null;
    });
    return daemonReset;
  }

  /**
   * A Stop has already halted all input, so a daemon that does not come back in time must not
   * block later work: unlike an uncertain action, it leaves `unavailableReason` alone, and calls
   * work again as soon as the desktop supervisor has the daemon back.
   */
  function resetDaemonAfterStop(socketPath: string, reason: string): Promise<void> {
    daemonReset ??= (async () => {
      resetProxy();
      try {
        await stopDaemonAndRecover(socketPath, reason);
      } catch (cause) {
        throw new Error(STOP_RESET_FAILED_MESSAGE, { cause });
      }
    })().finally(() => {
      daemonReset = null;
    });
    return daemonReset;
  }

  async function resetDaemonOnce(reason: string): Promise<void> {
    resetProxy();
    const socketPath = cuaDriverSocketPath();
    if (!socketPath) {
      unavailableReason = `Computer Use is unavailable after an uncertain action: ${reason}`;
      throw new Error(unavailableReason);
    }
    try {
      await stopDaemonAndRecover(socketPath, reason);
    } catch (error) {
      unavailableReason = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  /**
   * User Stop: nothing queued before it reaches the driver, the call in flight settles now, and
   * the proxy dies at once. A socket daemon is then restarted under the queue, so later work
   * never talks to a daemon mid-restart; without a socket the killed stdio proxy was the driver.
   */
  function stopAllActivity(reason: string): Promise<"reset" | "idle"> {
    calls.halt(new Error(COMPUTER_USE_STOPPED_BY_USER_MESSAGE));
    const socketPath = cuaDriverSocketPath();
    const hadProxy = isSessionAlive(session);
    resetProxy();
    // Without a daemon socket the stdio proxy was the driver: killing it stopped all input.
    if (!socketPath) return Promise.resolve(hadProxy ? "reset" : "idle");
    // A second Stop while this one waits must not cancel the restart it is waiting for.
    stopInFlight ??= calls
      .enqueue(() => resetDaemonAfterStop(socketPath, reason), { survivesHalt: true })
      .finally(() => {
        stopInFlight = null;
      });
    return stopInFlight.then(() => "reset" as const);
  }

  const resetAfterUncertainAction = (reason: string) =>
    Effect.tryPromise({
      try: () => resetDaemonAfterUncertainAction(reason),
      catch: (cause) =>
        toDriverError(cause, "Failed to reset Computer Use after an uncertain action."),
    });

  return {
    // Read when used, like the session itself: the backend env is fixed for one launch.
    get allowedTools() {
      return new Set(readRuntimeProfile().profile?.policy.requiredTools ?? []);
    },
    callTool: (name, args) =>
      Effect.flatMap(requireCurrentAdmission, (admission) =>
        Effect.callback<CuaDriverCallResult, CuaDriverError>((resume) => {
          let active = true;
          void calls
            .enqueue((isCurrent) =>
              callToolViaSession(name, args, () => isCurrent() && admission.isCurrent()),
            )
            .then(
              (result) => {
                if (active) resume(Effect.succeed(result));
              },
              (cause) => {
                if (active) {
                  resume(
                    Effect.fail(toDriverError(cause, `Failed to call cua-driver tool '${name}'.`)),
                  );
                }
              },
            );
          return Effect.sync(() => {
            active = false;
          }).pipe(
            Effect.andThen(
              MUTATING_TOOLS.has(name)
                ? resetAfterUncertainAction(`Tool '${name}' was interrupted.`).pipe(Effect.ignore)
                : Effect.sync(resetProxy),
            ),
          );
        }),
      ),
    // Every call inside the exclusive lock re-checks the admission, so an action that waited
    // through a Stop fails at its first driver call (`start_session`) instead of starting.
    runDoctor: () =>
      Effect.andThen(requireCurrentAdmission, () =>
        Effect.tryPromise({
          try: () =>
            calls.enqueue(async (isCurrent) =>
              formatCuaDriverHealthReport(await callToolViaSession("health_report", {}, isCurrent)),
            ),
          catch: (cause) => toDriverError(cause, "Failed to read cua-driver health."),
        }),
      ),
    generation: () => epoch,
    withExclusiveAccess: (effect) => operationSemaphore.withPermit(effect),
    resetProxy: Effect.sync(resetProxy),
    resetAfterUncertainAction,
    stopAllActivity: (reason) =>
      Effect.tryPromise({
        try: () => stopAllActivity(reason),
        catch: (cause) => toDriverError(cause, STOP_RESET_FAILED_MESSAGE),
      }),
    dispose: Effect.sync(() => {
      resetProxy();
    }),
  };
}

export const CuaDriverLive = Layer.succeed(CuaDriver, makeCuaDriver());
