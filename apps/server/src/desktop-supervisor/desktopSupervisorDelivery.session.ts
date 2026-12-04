import type {
  OrchestrationApplicationAckInput,
  OrchestrationApplicationAckResult,
  OrchestrationBaselineAckInput,
  OrchestrationBaselineAckResult,
  OrchestrationDeliveryLifecycle,
  OrchestrationDeliveryRecovery,
  OrchestrationDeliveryRoute,
  OrchestrationDeliveryStreamItem,
} from "@bigbud/contracts/orchestration/orchestration.delivery.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import type { OrchestrationReplayEventsResult } from "@bigbud/contracts/orchestration/orchestration.rpc.ts";
import type { OrchestrationDeliverySessionEndReason } from "@bigbud/contracts/server/connectionDiagnostics.ts";

import { AsyncBoundedChannel } from "./desktopSupervisorChannel.ts";
import {
  DESKTOP_SUPERVISOR_INPUT_CAPACITY,
  DESKTOP_SUPERVISOR_OUTPUT_CAPACITY,
  DESKTOP_SUPERVISOR_REPLAY_BUDGETS,
  DESKTOP_SUPERVISOR_RESTART_ATTEMPTS,
} from "./desktopSupervisorConfig.ts";
import type { DesktopSupervisorDeliveryCoordinator } from "./desktopSupervisorDelivery.ts";
import type { DesktopSupervisorOwner } from "./desktopSupervisorDelivery.types.ts";
import { isDesktopSupervisorIncompatibleProtocolError } from "./desktopSupervisorProtocol.ts";
import { DesktopSupervisorShadowComparator } from "./desktopSupervisorShadow.ts";
import { deliverBatch } from "./desktopSupervisorDelivery.session.batch.ts";
import { acknowledgeProjectionBaseline } from "./desktopSupervisorDelivery.session.baseline.ts";
import { requestProjectionBaseline } from "./desktopSupervisorDelivery.session.recovery.ts";
import { inspectCompleteReplay } from "./desktopSupervisorDelivery.session.replay.ts";
import { collectDeliveryBatch } from "./desktopSupervisorDelivery.session.queue.ts";
import { acknowledgeDeliveryBatch } from "./desktopSupervisorDelivery.session.ack.ts";

export type AckGate = {
  readonly batchId: string;
  readonly consumerId: string;
  readonly consumerGeneration: number;
  readonly finalSequence: number;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
};

export type BaselineGate = {
  readonly recoveryId: string;
  readonly targetSequence: number;
  readonly reasonCode: OrchestrationDeliveryRecovery["reasonCode"];
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
};

export class DesktopSupervisorDeliverySession {
  readonly input = new AsyncBoundedChannel<OrchestrationEvent>(DESKTOP_SUPERVISOR_INPUT_CAPACITY);
  readonly output = new AsyncBoundedChannel<OrchestrationDeliveryStreamItem>(
    DESKTOP_SUPERVISOR_OUTPUT_CAPACITY,
  );
  generation: number;
  route: OrchestrationDeliveryRoute;
  acknowledgedSequence: number;
  deliverySequence: number;
  restartAttempt = 0;
  hasAttached = false;
  closed = false;
  endReason: OrchestrationDeliverySessionEndReason | null = null;
  ackGate: AckGate | null = null;
  baselineGate: BaselineGate | null = null;
  lastBaseline: { readonly recoveryId: string; readonly sequence: number } | null = null;
  private baselineInstallation: {
    readonly recoveryId: string;
    readonly serverEpoch: string;
    readonly sequence: number;
    readonly promise: Promise<OrchestrationBaselineAckResult>;
  } | null = null;
  readonly acknowledgedBatches = new Map<string, { received: number; applied: number }>();
  readonly pending = new Map<number, OrchestrationEvent>();
  readonly shadow: DesktopSupervisorShadowComparator;
  private attachedGeneration: number | null = null;
  private attachedOwner: DesktopSupervisorOwner | null = null;
  consecutiveDeliveryFailures = 0;
  /** True while the run loop waits for the next live event. */
  private idle = false;
  private externalRecovery: Promise<void> | null = null;

  constructor(
    readonly coordinator: DesktopSupervisorDeliveryCoordinator,
    readonly consumerId: string,
    generation: number,
    appliedSequence: number,
    route: OrchestrationDeliveryRoute,
    readonly readReplay: (
      fromSequenceExclusive: number,
      limit?: number,
    ) => Promise<OrchestrationReplayEventsResult>,
  ) {
    this.generation = generation;
    this.acknowledgedSequence = appliedSequence;
    this.deliverySequence = appliedSequence;
    this.route = route;
    this.shadow = new DesktopSupervisorShadowComparator(appliedSequence);
  }

  start(): void {
    void this.run().catch((cause: unknown) => this.fail(cause));
  }

  private fail(cause: unknown): void {
    if (this.closed) return;
    const error = cause instanceof Error ? cause : new Error(String(cause));
    this.markEnded("session-failed");
    void this.emitLifecycle("degraded", error.name).finally(() => this.close());
  }

  /**
   * Restarts the supervisor attachment of an idle session now rather than on its next batch
   * (owner-link ForceReconnect). A session with a batch in flight already recovers when the
   * invalidated client fails that batch, so it is left to its run loop.
   */
  requestRecovery(reasonCode: string): void {
    if (this.closed || this.route !== "supervisor" || !this.idle || this.ackGate) return;
    if (this.externalRecovery) return;
    this.externalRecovery = this.recoverSupervisor(reasonCode)
      .catch((cause: unknown) => this.fail(cause))
      .finally(() => {
        this.externalRecovery = null;
      });
  }

  acknowledge(input: OrchestrationApplicationAckInput): Promise<OrchestrationApplicationAckResult> {
    return acknowledgeDeliveryBatch(this, input);
  }

  acknowledgeBaseline(
    input: OrchestrationBaselineAckInput,
  ): Promise<OrchestrationBaselineAckResult> {
    if (
      this.closed ||
      input.consumerId !== this.consumerId ||
      input.consumerGeneration !== this.generation ||
      input.serverEpoch !== this.coordinator.serverEpoch ||
      !this.coordinator.isAuthoritative(this)
    ) {
      return Promise.resolve({
        accepted: false,
        fenced: true,
        acknowledgedSequence: this.acknowledgedSequence,
      });
    }
    const inProgress = this.baselineInstallation;
    if (inProgress) {
      if (
        inProgress.recoveryId === input.recoveryId &&
        inProgress.serverEpoch === input.serverEpoch &&
        inProgress.sequence === input.appliedProjectionSequence
      ) {
        return inProgress.promise;
      }
      return Promise.resolve({
        accepted: false,
        fenced: true,
        acknowledgedSequence: this.acknowledgedSequence,
      });
    }
    const promise = acknowledgeProjectionBaseline(this, input).finally(() => {
      if (this.baselineInstallation?.promise === promise) this.baselineInstallation = null;
    });
    this.baselineInstallation = {
      recoveryId: input.recoveryId,
      serverEpoch: input.serverEpoch,
      sequence: input.appliedProjectionSequence,
      promise,
    };
    return promise;
  }

  failInFlight(error: Error): void {
    const gate = this.ackGate;
    if (!gate) return;
    this.ackGate = null;
    gate.reject(error);
  }

  setAttachment(owner: DesktopSupervisorOwner, generation: number): void {
    this.attachedOwner = owner;
    this.attachedGeneration = generation;
    this.hasAttached = true;
  }

  clearAttachment(): { owner: DesktopSupervisorOwner; generation: number } | null {
    const owner = this.attachedOwner;
    const generation = this.attachedGeneration;
    this.attachedOwner = null;
    this.attachedGeneration = null;
    this.hasAttached = false;
    return owner && generation !== null ? { owner, generation } : null;
  }

  isAttachedTo(owner: DesktopSupervisorOwner): boolean {
    return this.attachedOwner === owner && this.attachedGeneration === this.generation;
  }

  /** Records why the session ended for diagnostics; the first reason wins. */
  markEnded(reason: OrchestrationDeliverySessionEndReason): void {
    this.endReason ??= reason;
  }

  close(reason = "subscription_closed"): void {
    if (this.closed) return;
    if (reason === "subscription_superseded") this.markEnded("superseded");
    this.closed = true;
    this.failInFlight(new Error(`desktop delivery ${reason}`));
    const baselineGate = this.baselineGate;
    this.baselineGate = null;
    baselineGate?.reject(new Error(`desktop delivery ${reason}`));
    if (this.baselineInstallation && this.route === "supervisor") {
      void this.coordinator.fenceSupervisor(this, "baseline_subscription_closed");
    }
    this.input.close();
    this.output.close();
    this.coordinator.detachSupervisor(this, reason);
    this.coordinator.remove(this);
  }

  private async run(): Promise<void> {
    if (this.route === "supervisor") {
      await this.emitLifecycle("connecting");
      await this.recoverSupervisor("initial_attach");
    } else if (this.route === "fallback-fenced") {
      await this.emitLifecycle("degraded", this.coordinator.configReasonCode);
      await this.emitLifecycle("fallback", this.coordinator.configReasonCode);
      await this.loadReplay();
    } else {
      await this.emitLifecycle("connecting");
      await this.loadReplay();
      await this.emitLifecycle("live");
    }
    while (!this.closed) {
      this.idle = true;
      const events = await this.nextBatch();
      this.idle = false;
      if (!events) return;
      if (this.externalRecovery) await this.externalRecovery;
      if (this.closed) return;
      try {
        await deliverBatch(this, events);
      } catch (cause) {
        if (this.closed) return;
        if (this.route !== "supervisor") throw cause;
        for (const event of events) this.pending.set(event.sequence, event);
        this.consecutiveDeliveryFailures += 1;
        await this.recoverSupervisor(
          cause instanceof Error ? cause.name : "supervisor_delivery_failure",
        );
      }
    }
  }

  private async nextBatch(): Promise<ReadonlyArray<OrchestrationEvent> | null> {
    const first = await this.nextEvent();
    if (!first) return null;
    return collectDeliveryBatch({
      first,
      channel: this.input,
      pending: this.pending,
      deliverySequence: this.deliverySequence,
    });
  }

  private async nextEvent(): Promise<OrchestrationEvent | null> {
    for (;;) {
      const nextSequence = Math.min(...this.pending.keys());
      if (Number.isFinite(nextSequence)) {
        const event = this.pending.get(nextSequence);
        this.pending.delete(nextSequence);
        if (event && event.sequence > this.deliverySequence) return event;
      }
      const event = await this.input.take();
      if (!event) return null;
      if (event.sequence > this.deliverySequence) return event;
    }
  }

  private async recoverSupervisor(reasonCode: string): Promise<void> {
    await this.emitLifecycle(this.restartAttempt === 0 ? "connecting" : "reconnecting", reasonCode);
    if (this.consecutiveDeliveryFailures >= DESKTOP_SUPERVISOR_RESTART_ATTEMPTS) {
      await this.coordinator.fenceSupervisor(this, "recovery_budget_exhausted");
      this.route = "fallback-fenced";
      this.shadow.observeFallbackFence();
      await this.emitLifecycle("degraded", reasonCode);
      await this.emitLifecycle("fallback", "recovery_budget_exhausted");
      await this.loadReplay();
      return;
    }
    let recovered: boolean;
    try {
      recovered = await this.coordinator.recover(this);
    } catch (cause) {
      if (!isDesktopSupervisorIncompatibleProtocolError(cause)) throw cause;
      await this.emitLifecycle("incompatible", "incompatible_protocol");
      this.markEnded("session-failed");
      this.close();
      return;
    }
    if (this.closed) return;
    if (!recovered) {
      this.route = "fallback-fenced";
      this.shadow.observeFallbackFence();
      await this.emitLifecycle("degraded", reasonCode);
      await this.emitLifecycle("fallback", "recovery_budget_exhausted");
      await this.loadReplay();
      return;
    }
    await this.loadReplay();
    await this.emitLifecycle("live");
  }

  private async loadReplay(): Promise<void> {
    for (;;) {
      const inspection = await inspectCompleteReplay({
        acknowledgedSequence: this.acknowledgedSequence,
        readReplay: this.readReplay,
        budget: DESKTOP_SUPERVISOR_REPLAY_BUDGETS[this.route],
      });
      if (!inspection.recoveryReason) {
        this.installReplay(inspection.replay);
        return;
      }
      await requestProjectionBaseline(
        this,
        inspection.recoveryReason,
        inspection.replay.latestSequence,
        inspection,
      );
    }
  }

  private installReplay(replay: OrchestrationReplayEventsResult): void {
    for (const event of replay.events) {
      if (event.sequence > this.deliverySequence) this.pending.set(event.sequence, event);
    }
  }

  emitLifecycle(
    state: OrchestrationDeliveryLifecycle["state"],
    reasonCode?: string,
  ): Promise<boolean> {
    return this.output.offer({
      type: "lifecycle",
      route: this.route,
      consumerId: this.consumerId,
      consumerGeneration: this.generation,
      state,
      acknowledgedSequence: this.acknowledgedSequence,
      restartAttempt: this.restartAttempt,
      ...(reasonCode ? { reasonCode } : {}),
    });
  }
}
