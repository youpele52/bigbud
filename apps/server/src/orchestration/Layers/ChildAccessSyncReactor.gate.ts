/**
 * Keeps live propagation away from children the one-time reconcile has not classified yet
 * (child-access-follows-parent plan, step 6).
 *
 * Migration 215 starts every child as following. Until the reconcile reads a child's history,
 * a sync from its parent (a live change, or an event the reconcile itself emits) would stamp
 * it `parent` and the reconcile would then leave it alone, losing a level the user had set by
 * hand. While the reconcile is unfinished, propagation therefore skips children after its
 * cursor; the reconcile syncs each of them itself once it has classified it.
 *
 * The reconcile handles one child and the handler one event under the same lock, so neither
 * sees a child half-classified. Children are compared by thread ID, as the reconcile pages
 * through them in that order.
 *
 * @module ChildAccessSyncReactor.gate
 */
import type { Effect } from "effect";
import { Semaphore } from "effect";

export function makeReconcileGate() {
  const lock = Semaphore.makeUnsafe(1);
  let completed = true;
  let classifiedThrough = "";
  return {
    /** Whether propagation may sync this child now. */
    allows: (childId: string) => completed || childId <= classifiedThrough,
    /** The reconcile is unfinished: children after `afterThreadId` are not classified yet. */
    close: (afterThreadId: string) => {
      completed = false;
      classifiedThrough = afterThreadId;
    },
    /** The reconcile has classified (and marked or synced) this child. */
    classified: (childId: string) => {
      if (childId > classifiedThrough) classifiedThrough = childId;
    },
    /** Every existing child has been classified. */
    complete: () => {
      completed = true;
    },
    /** Runs `effect` exclusively with the reconcile of one child or the handling of one event. */
    exclusive: <A, E, R>(effect: Effect.Effect<A, E, R>) => lock.withPermits(1)(effect),
  };
}

export type ReconcileGate = ReturnType<typeof makeReconcileGate>;
