import { Effect, Layer } from "effect";
import { makeBrowserUploadSessionRegistryTestLayer } from "./TransferBrowserUploadRegistry.ts";
import { TransferManager, type TransferManagerShape } from "./TransferManager.ts";

const notImplemented = () => Effect.die("Transfer manager is unavailable in the HTTP router seam.");

export const TransferManagerTestLayer = Layer.mergeAll(
  Layer.succeed(TransferManager, {
    create: notImplemented,
    startResolved: notImplemented,
    pause: notImplemented,
    pauseAll: notImplemented,
    resume: notImplemented,
    resumeAll: notImplemented,
    cancel: notImplemented,
    cancelAll: notImplemented,
    targetConnected: notImplemented,
    subscribe: () => Effect.succeed(() => undefined),
    subscribeAll: () => Effect.succeed(() => undefined),
    list: () => Effect.succeed([]),
    publication: () => Effect.succeed(undefined),
    updateProgress: notImplemented,
    transition: notImplemented,
    saveResults: notImplemented,
    recordFinderDelivery: notImplemented,
    clearHistory: notImplemented,
    enqueueCleanup: notImplemented,
    pendingCleanup: () => Effect.succeed([]),
    removeHostFiles: notImplemented,
  } satisfies TransferManagerShape),
  makeBrowserUploadSessionRegistryTestLayer(),
);
