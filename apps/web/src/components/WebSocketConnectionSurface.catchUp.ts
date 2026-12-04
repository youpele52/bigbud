import { useEffect, useRef } from "react";

import {
  getOrchestrationDeliveryCatchUp,
  type OrchestrationDeliveryCatchUp,
  useOrchestrationDeliveryCatchUp,
} from "../rpc/orchestrationDeliveryState";
import { toastManager } from "./ui/toast";

/** Short replays finish before this, so a reconnect that catches up instantly shows nothing. */
export const CATCH_UP_TOAST_DELAY_MS = 400;

export function describeCatchUp(catchUp: OrchestrationDeliveryCatchUp): string {
  const missed = Math.max(1, catchUp.targetSequence - catchUp.fromSequence);
  return `Applying ${missed} missed ${missed === 1 ? "update" : "updates"} from the last applied event.`;
}

/** Blue while replay is applying, so a replay is distinguishable from a frozen stream. */
export function buildCatchUpToast(catchUp: OrchestrationDeliveryCatchUp) {
  return {
    type: "loading" as const,
    title: "Catching up",
    description: describeCatchUp(catchUp),
    timeout: 0,
    data: { hideCopyButton: true },
  };
}

/** Shows the catch-up toast after a short delay and closes it once replay is applied. */
export function useDeliveryCatchUpToast(): void {
  const catchUp = useOrchestrationDeliveryCatchUp();
  const toastIdRef = useRef<ReturnType<typeof toastManager.add> | null>(null);

  useEffect(() => {
    if (!catchUp) {
      if (toastIdRef.current) toastManager.close(toastIdRef.current);
      toastIdRef.current = null;
      return;
    }
    if (toastIdRef.current) {
      toastManager.update(toastIdRef.current, buildCatchUpToast(catchUp));
      return;
    }
    const timeoutId = window.setTimeout(() => {
      if (getOrchestrationDeliveryCatchUp() !== catchUp || toastIdRef.current) return;
      toastIdRef.current = toastManager.add(buildCatchUpToast(catchUp));
    }, CATCH_UP_TOAST_DELAY_MS);
    return () => window.clearTimeout(timeoutId);
  }, [catchUp]);

  useEffect(
    () => () => {
      if (toastIdRef.current) toastManager.close(toastIdRef.current);
      toastIdRef.current = null;
    },
    [],
  );
}
