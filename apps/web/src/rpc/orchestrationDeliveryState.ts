import { useSyncExternalStore } from "react";
import type { OrchestrationDeliveryLifecycle } from "@bigbud/contracts";

let snapshot: OrchestrationDeliveryLifecycle | null = null;
const listeners = new Set<() => void>();

export function setOrchestrationDeliveryLifecycle(
  lifecycle: OrchestrationDeliveryLifecycle | null,
): void {
  snapshot = lifecycle;
  for (const listener of listeners) listener();
}

export function getOrchestrationDeliveryLifecycle(): OrchestrationDeliveryLifecycle | null {
  return snapshot;
}

export function useOrchestrationDeliveryLifecycle(): OrchestrationDeliveryLifecycle | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getOrchestrationDeliveryLifecycle,
    getOrchestrationDeliveryLifecycle,
  );
}

export function resetOrchestrationDeliveryLifecycleForTests(): void {
  setOrchestrationDeliveryLifecycle(null);
  setOrchestrationDeliveryCatchUp(null);
}

/** Replay this window is still applying after a resubscribe; null once caught up. */
export interface OrchestrationDeliveryCatchUp {
  readonly fromSequence: number;
  readonly targetSequence: number;
}

let catchUpSnapshot: OrchestrationDeliveryCatchUp | null = null;
const catchUpListeners = new Set<() => void>();

export function setOrchestrationDeliveryCatchUp(catchUp: OrchestrationDeliveryCatchUp | null) {
  if (catchUpSnapshot === catchUp) return;
  catchUpSnapshot = catchUp;
  for (const listener of catchUpListeners) listener();
}

export function getOrchestrationDeliveryCatchUp(): OrchestrationDeliveryCatchUp | null {
  return catchUpSnapshot;
}

export function useOrchestrationDeliveryCatchUp(): OrchestrationDeliveryCatchUp | null {
  return useSyncExternalStore(
    (listener) => {
      catchUpListeners.add(listener);
      return () => catchUpListeners.delete(listener);
    },
    getOrchestrationDeliveryCatchUp,
    getOrchestrationDeliveryCatchUp,
  );
}
