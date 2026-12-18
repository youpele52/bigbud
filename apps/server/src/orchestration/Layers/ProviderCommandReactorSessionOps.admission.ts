import type { OrchestrationThread, ProviderSession } from "@bigbud/contracts";
import { Effect } from "effect";
import { isThreadWaitingForUser } from "../ThreadDispatchSafety.logic.ts";
import { ongoingProviderWorkError } from "./ProviderCommandReactorSessionOps.settings.ts";
import type { SessionOpServices } from "./ProviderCommandReactorSessionOps.types.ts";
import { buildThreadReconciliationCommand } from "./ProviderRuntimeIngestion.reconcile.ts";

// A turn may have finished between the orchestration read and live session discovery. Refresh
// once on conflict, before dispatch. Never infer idleness from a missing provider or elapsed time.
export const checkTurnAdmission = Effect.fn("checkTurnAdmission")(function* (
  services: SessionOpServices,
  thread: OrchestrationThread,
  activeSession: ProviderSession | undefined,
) {
  const conflict = ongoingProviderWorkError(thread, activeSession);
  if (!conflict) return { thread, activeSession };
  if (isThreadWaitingForUser(thread)) return yield* conflict;
  const current = yield* services.resolveThread(thread.id);
  const live = (yield* services.providerService.listSessions()).find(
    (s) => s.threadId === thread.id,
  );
  const epoch = thread.session?.sessionEpoch ?? 0;
  if (
    !current ||
    (current.session?.sessionEpoch ?? 0) !== epoch ||
    current.pendingTurnStart?.requestedSequence !== thread.pendingTurnStart?.requestedSequence ||
    current.pendingTurnStart?.messageId !== thread.pendingTurnStart?.messageId ||
    current.deletedAt != null ||
    current.deletingAt != null
  ) {
    // The request lost ownership. Neither dispatch nor report/park it against the newer owner.
    return undefined;
  }
  if (isThreadWaitingForUser(current))
    return yield* ongoingProviderWorkError(current, live) ?? conflict;
  const blocked = ongoingProviderWorkError(current, live);
  if (!blocked) {
    if (
      !live ||
      live.status !== "ready" ||
      live.sessionEpoch !== epoch ||
      live.provider !== current.session?.providerName
    )
      return yield* conflict;
    return { thread: current, activeSession: live };
  }
  const activeTurnId = current.session?.activeTurnId;
  if (
    !activeTurnId ||
    activeTurnId !== thread.session?.activeTurnId ||
    current.pendingTurnControlOperation ||
    current.pendingInterruptFlushIntent ||
    !live ||
    live.status !== "ready" ||
    live.activeTurnId != null ||
    live.sessionEpoch !== epoch ||
    live.provider !== current.session?.providerName ||
    !(Date.parse(live.updatedAt) >= Date.parse(current.session.updatedAt))
  )
    return yield* blocked;
  const command = buildThreadReconciliationCommand({
    thread: current,
    liveSession: live,
    occurredAt: live.updatedAt,
  });
  if (command?.type !== "thread.session.set" || command.session.status !== "ready")
    return yield* blocked;
  yield* services.setThreadSession({
    threadId: thread.id,
    session: command.session,
    createdAt: command.createdAt,
    expectedActiveTurnId: activeTurnId,
    expectedSessionEpoch: epoch,
  });
  const repaired = yield* services.resolveThread(thread.id);
  if (
    !repaired ||
    repaired.session?.status !== "ready" ||
    (repaired.session.sessionEpoch ?? 0) !== epoch ||
    repaired.pendingTurnStart?.requestedSequence !== current.pendingTurnStart?.requestedSequence ||
    repaired.deletingAt != null ||
    repaired.deletedAt != null ||
    isThreadWaitingForUser(repaired) ||
    ongoingProviderWorkError(repaired, live)
  )
    return yield* blocked;
  return { thread: repaired, activeSession: live };
});
