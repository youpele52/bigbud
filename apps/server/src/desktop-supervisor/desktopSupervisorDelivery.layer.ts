import { Effect, Layer } from "effect";

import { resolveDesktopSupervisorRuntimeConfig } from "./desktopSupervisorConfig.ts";
import {
  DesktopSupervisorDelivery,
  DesktopSupervisorDeliveryCoordinator,
} from "./desktopSupervisorDelivery.ts";
import { makeSupervisorSuspendedTimeObserver } from "./desktopSupervisorSuspendedTime.ts";

export const DesktopSupervisorDeliveryLive = Layer.effect(
  DesktopSupervisorDelivery,
  Effect.gen(function* () {
    const observer = yield* makeSupervisorSuspendedTimeObserver;
    const runFork = Effect.runForkWith(yield* Effect.services<never>());
    return yield* Effect.acquireRelease(
      Effect.sync(() => {
        const coordinator = new DesktopSupervisorDeliveryCoordinator(
          resolveDesktopSupervisorRuntimeConfig(),
        );
        coordinator.heartbeatEchoObserver = observer;
        coordinator.deliveryLog = (message, annotations) =>
          runFork(Effect.logInfo(message).pipe(Effect.annotateLogs(annotations)));
        return coordinator;
      }),
      (coordinator) => Effect.promise(() => coordinator.close()),
    );
  }),
);
