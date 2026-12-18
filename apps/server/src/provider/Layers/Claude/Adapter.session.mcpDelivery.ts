import { Effect, Fiber } from "effect";

import type { ClaudeMcpDelivery, ClaudeMcpDeliveryProbe } from "./Adapter.mcpDelivery.ts";

type DeliveryFiber = Fiber.Fiber<ClaudeMcpDelivery>;

/** Starts the CLI delivery probe so it overlaps bridge setup; interruption aborts the probe. */
export const forkMcpDeliveryProbe = (
  probe: ClaudeMcpDeliveryProbe | undefined,
  binary: string,
  environment: Readonly<Record<string, string | undefined>> | undefined,
): Effect.Effect<DeliveryFiber | undefined> =>
  probe
    ? Effect.forkChild(Effect.promise((signal) => probe(binary, environment, signal)))
    : Effect.undefined;

/**
 * Interrupts the probe when a setup step fails. `forkChild` children only stop when the
 * parent fiber exits, so without this a failed start would leave the probe running.
 */
export const interruptMcpDeliveryOnError =
  (fiber: DeliveryFiber | undefined) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    fiber ? self.pipe(Effect.onError(() => Fiber.interrupt(fiber))) : self;

/** Waits for the probe; the bridges exist by now, so a failed or interrupted probe cleans them up. */
export const joinMcpDelivery = (
  fiber: DeliveryFiber | undefined,
  cleanupBridges: () => Promise<void>,
): Effect.Effect<ClaudeMcpDelivery | undefined> =>
  fiber
    ? Fiber.join(fiber).pipe(
        Effect.onError(() => Effect.promise(cleanupBridges).pipe(Effect.ignore)),
      )
    : Effect.undefined;
