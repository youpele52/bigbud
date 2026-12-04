import type {
  OrchestrationApplicationAckInput,
  OrchestrationApplicationAckResult,
} from "@bigbud/contracts/orchestration/orchestration.delivery.ts";

import type { DesktopSupervisorDeliverySession } from "./desktopSupervisorDelivery.session.ts";

const ACKNOWLEDGED_BATCH_HISTORY_LIMIT = 256;

/** Verifies an application ACK against the session's in-flight batch gate and advances it. */
export async function acknowledgeDeliveryBatch(
  session: DesktopSupervisorDeliverySession,
  input: OrchestrationApplicationAckInput,
): Promise<OrchestrationApplicationAckResult> {
  if (
    session.closed ||
    input.consumerId !== session.consumerId ||
    input.consumerGeneration !== session.generation ||
    input.appliedThroughSequence < session.acknowledgedSequence
  ) {
    return { accepted: false, fenced: true, acknowledgedSequence: session.acknowledgedSequence };
  }
  const gate = session.ackGate;
  if (!gate || gate.batchId !== input.batchId) {
    if (
      session.acknowledgedBatches.get(input.batchId)?.received === input.receivedThroughSequence &&
      session.acknowledgedBatches.get(input.batchId)?.applied === input.appliedThroughSequence
    ) {
      return { accepted: true, fenced: false, acknowledgedSequence: session.acknowledgedSequence };
    }
    return { accepted: false, fenced: true, acknowledgedSequence: session.acknowledgedSequence };
  }
  if (
    gate.consumerId !== input.consumerId ||
    gate.consumerGeneration !== input.consumerGeneration ||
    input.receivedThroughSequence !== gate.finalSequence ||
    input.appliedThroughSequence !== gate.finalSequence ||
    input.receivedThroughSequence < session.acknowledgedSequence
  ) {
    return { accepted: false, fenced: true, acknowledgedSequence: session.acknowledgedSequence };
  }
  try {
    const sequence =
      session.route === "supervisor"
        ? await session.coordinator.acknowledgeSupervisor(input)
        : input.appliedThroughSequence;
    if (
      session.closed ||
      session.ackGate !== gate ||
      input.consumerGeneration !== session.generation ||
      !session.coordinator.isAuthoritative(session)
    ) {
      return { accepted: false, fenced: true, acknowledgedSequence: session.acknowledgedSequence };
    }
    if (sequence !== input.appliedThroughSequence) {
      throw new Error("desktop supervisor acknowledged an unexpected sequence");
    }
    session.acknowledgedSequence = sequence;
    session.deliverySequence = sequence;
    session.acknowledgedBatches.set(input.batchId, {
      received: input.receivedThroughSequence,
      applied: input.appliedThroughSequence,
    });
    if (session.acknowledgedBatches.size > ACKNOWLEDGED_BATCH_HISTORY_LIMIT) {
      session.acknowledgedBatches.delete(session.acknowledgedBatches.keys().next().value!);
    }
    session.shadow.observeAcknowledgement(input.batchId, sequence);
    if (session.route === "supervisor") {
      session.consecutiveDeliveryFailures = 0;
      session.restartAttempt = 0;
    }
    session.ackGate = null;
    gate.resolve();
    return { accepted: true, fenced: false, acknowledgedSequence: sequence };
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    session.ackGate = null;
    gate.reject(error);
    throw error;
  }
}
