import { randomUUID } from "node:crypto";

import { ServiceMap } from "effect";
import type {
  OrchestrationApplicationAckInput,
  OrchestrationApplicationAckResult,
  OrchestrationBaselineAckInput,
  OrchestrationBaselineAckResult,
} from "@bigbud/contracts/orchestration/orchestration.delivery.ts";

import {
  DESKTOP_SUPERVISOR_HEARTBEAT_MS,
  DESKTOP_SUPERVISOR_DETACHED_GENERATION_TOMBSTONE_CAPACITY,
  DESKTOP_SUPERVISOR_ACTIVE_SESSION_LIMIT,
  DESKTOP_SUPERVISOR_RESTART_ATTEMPTS,
  DESKTOP_SUPERVISOR_RESTART_WINDOW_MS,
  waitForDesktopSupervisorRestart,
  type DesktopSupervisorRuntimeConfig,
} from "./desktopSupervisorConfig.ts";
import { DesktopSupervisorDeliverySession } from "./desktopSupervisorDelivery.session.ts";
import { installSessionSupervisorBaseline } from "./desktopSupervisorDelivery.baseline.session.ts";
import { hasLiveDesktopSupervisorSession } from "./desktopSupervisorDelivery.identity.ts";
import { hasOpenDeliveryConsumer } from "./desktopSupervisorDelivery.presence.ts";
import type {
  DesktopSupervisorDeliveryLog,
  DesktopSupervisorDeliveryShape,
  DesktopSupervisorOwner,
  DesktopSupervisorSubscription,
} from "./desktopSupervisorDelivery.types.ts";
import { DesktopSupervisorOwnerClient } from "./desktopSupervisorOwnerClient.ts";
import type {
  DesktopSupervisorApplicationAck,
  DesktopSupervisorEventBatch,
  DesktopSupervisorFrame,
} from "./desktopSupervisorProtocol.ts";
import { isDesktopSupervisorIncompatibleProtocolError } from "./desktopSupervisorProtocol.ts";
import { assertSupervisorBatchEcho } from "./desktopSupervisorDelivery.session.batch.ts";
import { DesktopSupervisorLinkMonitor } from "./desktopSupervisorDelivery.link.ts";
import {
  startDesktopSupervisorHeartbeat,
  type DesktopSupervisorHeartbeatEcho,
} from "./desktopSupervisorDelivery.heartbeat.ts";

export class DesktopSupervisorDeliveryCoordinator implements DesktopSupervisorDeliveryShape {
  readonly serverEpoch = randomUUID();
  readonly configReasonCode: string;
  private readonly generations = new Map<string, number>();
  private generationCounter = 0;
  private readonly sessions = new Map<string, DesktopSupervisorDeliverySession>();
  private readonly authoritativeSessions = new Map<string, DesktopSupervisorDeliverySession>();
  private client: DesktopSupervisorOwner | null = null;
  private clientPromise: Promise<DesktopSupervisorOwner> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** Receives each heartbeat echo; the layer forwards suspended time to sleep epochs. */
  heartbeatEchoObserver: ((echo: DesktopSupervisorHeartbeatEcho) => void) | null = null;
  private closed = false;
  /** Structured log for delivery decisions; the layer forwards it to the server log. */
  deliveryLog: DesktopSupervisorDeliveryLog | null = null;
  /** Supervisor-reported owner-link health (protocol 1.5 pushed snapshots). */
  readonly link = new DesktopSupervisorLinkMonitor({
    sessions: () => this.authoritativeSessions.values(),
    log: (message, annotations) => this.deliveryLog?.(message, annotations),
    forceReconnect: (client, cause) => this.invalidateClient(cause, client),
  });
  private readonly ownerFactory: () => Promise<DesktopSupervisorOwner>;

  constructor(
    readonly config: DesktopSupervisorRuntimeConfig,
    ownerFactory?: () => Promise<DesktopSupervisorOwner>,
    private readonly consumerIdentityCapacity = DESKTOP_SUPERVISOR_DETACHED_GENERATION_TOMBSTONE_CAPACITY,
    private readonly activeSessionLimit = DESKTOP_SUPERVISOR_ACTIVE_SESSION_LIMIT,
  ) {
    this.configReasonCode = config.mode === "supervisor" ? "configured" : config.reasonCode;
    this.ownerFactory =
      ownerFactory ??
      (() => {
        if (config.mode !== "supervisor") {
          return Promise.reject(new Error("desktop supervisor binary is not configured"));
        }
        return DesktopSupervisorOwnerClient.start({
          binaryPath: config.binaryPath,
          clientInstanceId: this.serverEpoch,
        });
      });
  }

  async open(
    input: Parameters<DesktopSupervisorDeliveryShape["open"]>[0],
  ): Promise<DesktopSupervisorSubscription> {
    if (this.closed) throw new Error("desktop supervisor delivery coordinator is closed");
    const previous = this.authoritativeSessions.get(input.consumerId);
    if (!previous && this.authoritativeSessions.size >= this.activeSessionLimit) {
      throw new Error("desktop supervisor active session limit reached");
    }
    previous?.close("subscription_superseded");
    const generation = this.allocateGeneration(input.consumerId);
    const session = new DesktopSupervisorDeliverySession(
      this,
      input.consumerId,
      generation,
      input.appliedSequence,
      this.config.mode,
      input.readReplay,
    );
    this.sessions.set(this.sessionKey(input.consumerId, generation), session);
    this.authoritativeSessions.set(input.consumerId, session);
    session.start();
    return {
      consumerId: input.consumerId,
      offer: (event) => Promise.resolve(session.input.tryOffer(event)),
      take: () => session.output.take(),
      close: () => session.close(),
      endReason: () => session.endReason,
    };
  }

  acknowledge(input: OrchestrationApplicationAckInput): Promise<OrchestrationApplicationAckResult> {
    const session = this.sessions.get(this.sessionKey(input.consumerId, input.consumerGeneration));
    if (session) return session.acknowledge(input);
    return Promise.resolve({
      accepted: false,
      fenced: true,
      acknowledgedSequence: 0,
    });
  }

  acknowledgeBaseline(
    input: OrchestrationBaselineAckInput,
  ): Promise<OrchestrationBaselineAckResult> {
    const session = this.sessions.get(this.sessionKey(input.consumerId, input.consumerGeneration));
    if (session) return session.acknowledgeBaseline(input);
    return Promise.resolve({ accepted: false, fenced: true, acknowledgedSequence: 0 });
  }

  hasOpenConsumer(): boolean {
    return !this.closed && hasOpenDeliveryConsumer(this.authoritativeSessions.values());
  }

  lowestAcknowledgedSequence(): number | null {
    let oldest: number | null = null;
    for (const session of this.authoritativeSessions.values()) {
      if (session.closed) continue;
      oldest = Math.min(oldest ?? session.acknowledgedSequence, session.acknowledgedSequence);
    }
    return oldest;
  }

  get retainedConsumerGenerationCount(): number {
    return this.generations.size;
  }
  async recover(session: DesktopSupervisorDeliverySession): Promise<boolean> {
    if (
      this.config.mode !== "supervisor" ||
      session.route !== "supervisor" ||
      !this.isAuthoritative(session)
    ) {
      return false;
    }
    const startedAt = Date.now();
    for (let attempt = 1; attempt <= DESKTOP_SUPERVISOR_RESTART_ATTEMPTS; attempt += 1) {
      if (this.closed || session.closed || !this.isAuthoritative(session)) return false;
      session.restartAttempt = attempt;
      if (session.hasAttached) {
        session.clearAttachment();
        this.invalidateClient(new Error("desktop supervisor generation fenced for recovery"));
        this.deleteSessionKeys(session);
        session.generation = this.allocateGeneration(session.consumerId);
        this.sessions.set(this.sessionKey(session.consumerId, session.generation), session);
      }
      try {
        const client = await this.startClient();
        if (this.closed || session.closed || !this.isAuthoritative(session)) return false;
        const generation = session.generation;
        const acknowledged = await client.attach({
          consumerId: session.consumerId,
          consumerGeneration: generation,
          serverEpoch: this.serverEpoch,
          appliedSequence: session.acknowledgedSequence,
        });
        if (acknowledged !== session.acknowledgedSequence) {
          throw new Error(
            "desktop supervisor attach cursor does not match verified application ACK",
          );
        }
        if (this.closed || session.closed || !this.isAuthoritative(session)) {
          await client
            .detach({
              consumerId: session.consumerId,
              consumerGeneration: generation,
              reason: "subscription_closed_during_attach",
            })
            .catch(() => undefined);
          return false;
        }
        session.setAttachment(client, generation);
        return true;
      } catch (cause) {
        if (this.closed || session.closed || !this.isAuthoritative(session)) return false;
        this.invalidateClient(cause);
        if (isDesktopSupervisorIncompatibleProtocolError(cause)) throw cause;
        if (
          attempt === DESKTOP_SUPERVISOR_RESTART_ATTEMPTS ||
          Date.now() - startedAt >= DESKTOP_SUPERVISOR_RESTART_WINDOW_MS
        ) {
          return false;
        }
        await waitForDesktopSupervisorRestart(attempt);
      }
    }
    return false;
  }

  async deliverSupervisor(batch: DesktopSupervisorEventBatch): Promise<void> {
    const client = await this.startClient();
    assertSupervisorBatchEcho(batch, await client.enqueue(batch));
  }

  async acknowledgeSupervisor(input: OrchestrationApplicationAckInput): Promise<number> {
    return (await this.startClient()).acknowledge(input as DesktopSupervisorApplicationAck);
  }

  async installSupervisorBaseline(
    session: DesktopSupervisorDeliverySession,
    input: OrchestrationBaselineAckInput,
  ): Promise<number> {
    return installSessionSupervisorBaseline(
      session,
      input,
      this.serverEpoch,
      () => this.isAuthoritative(session),
      () => this.startClient(),
      () => this.recover(session),
    );
  }

  async fenceSupervisor(session: DesktopSupervisorDeliverySession, reason: string): Promise<void> {
    if (this.authoritativeSessions.get(session.consumerId) !== session) return;
    session.clearAttachment();
    const client = this.client;
    this.client = null;
    this.clientPromise = null;
    if (client) await client.close(`fenced_${reason}`).catch(() => undefined);
  }

  remove(session: DesktopSupervisorDeliverySession): void {
    this.deleteSessionKeys(session);
    if (this.authoritativeSessions.get(session.consumerId) === session) {
      this.authoritativeSessions.delete(session.consumerId);
    }
    if (
      this.generations.get(session.consumerId) === session.generation &&
      !hasLiveDesktopSupervisorSession(this.authoritativeSessions, session.consumerId)
    ) {
      this.generations.delete(session.consumerId);
      this.generations.set(session.consumerId, session.generation);
    }
  }

  private deleteSessionKeys(session: DesktopSupervisorDeliverySession): void {
    for (const [key, candidate] of this.sessions) {
      if (candidate === session) this.sessions.delete(key);
    }
  }

  detachSupervisor(session: DesktopSupervisorDeliverySession, reason: string): void {
    const attachment = session.clearAttachment();
    if (!attachment) return;
    void attachment.owner
      .detach({
        consumerId: session.consumerId,
        consumerGeneration: attachment.generation,
        reason,
      })
      .catch(() => undefined);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    for (const session of new Set(this.sessions.values())) {
      session.markEnded("server-shutdown");
      session.close();
    }
    this.sessions.clear();
    this.authoritativeSessions.clear();
    const client = this.client;
    this.client = null;
    this.clientPromise = null;
    if (client) await client.close().catch(() => undefined);
  }

  private startClient(): Promise<DesktopSupervisorOwner> {
    if (this.client) return Promise.resolve(this.client);
    if (this.clientPromise) return this.clientPromise;
    if (this.config.mode !== "supervisor") {
      return Promise.reject(new Error("desktop supervisor binary is not configured"));
    }
    const started = this.ownerFactory().then((client) => {
      if (this.closed) {
        void client.close("coordinator_closed");
        throw new Error("desktop supervisor coordinator closed during startup");
      }
      this.client = client;
      this.clientPromise = null;
      this.link.reset();
      client.onFailure((error) => this.invalidateClient(error, client));
      client.onFrame((frame) => this.handleUnsolicitedFrame(frame, client));
      this.ensureHeartbeat();
      return client;
    });
    const guarded = started.catch((cause) => {
      if (this.clientPromise === guarded) this.clientPromise = null;
      throw cause;
    });
    this.clientPromise = guarded;
    return guarded;
  }

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = startDesktopSupervisorHeartbeat({
      intervalMs: DESKTOP_SUPERVISOR_HEARTBEAT_MS,
      getClient: () => this.client,
      isClosed: () => this.closed,
      onFailure: (cause, client) => this.invalidateClient(cause, client),
      onEcho: (echo) => this.heartbeatEchoObserver?.(echo),
    });
  }

  private handleUnsolicitedFrame(
    frame: DesktopSupervisorFrame,
    client: DesktopSupervisorOwner,
  ): boolean {
    if (frame.type === "metricsSnapshot") {
      if (this.client === client) this.link.observe(frame, client);
      return true;
    }
    if (frame.type !== "recoveryRequired") return false;
    const session = this.sessions.get(
      this.sessionKey(frame.value.consumerId, frame.value.consumerGeneration),
    );
    if (session?.generation === frame.value.consumerGeneration) {
      session.failInFlight(new Error(`desktop supervisor recovery: ${frame.value.reasonCode}`));
    }
    return true;
  }

  private invalidateClient(cause: unknown, expected?: DesktopSupervisorOwner): void {
    if (expected && this.client !== expected) return;
    const client = this.client;
    this.client = null;
    this.clientPromise = null;
    const error = cause instanceof Error ? cause : new Error(String(cause));
    for (const session of new Set(this.sessions.values())) {
      if (client && session.isAttachedTo(client)) session.clearAttachment();
      session.failInFlight(error);
    }
    this.link.reset();
    if (client) void client.close("connection_invalidated");
  }

  private allocateGeneration(consumerId: string): number {
    if (
      !this.generations.has(consumerId) &&
      this.generations.size >= this.consumerIdentityCapacity
    ) {
      let evictable: string | undefined;
      for (const candidate of this.generations.keys()) {
        if (!hasLiveDesktopSupervisorSession(this.authoritativeSessions, candidate)) {
          evictable = candidate;
          break;
        }
      }
      if (!evictable) throw new Error("desktop supervisor consumer identity limit reached");
      this.generations.delete(evictable);
    }
    this.generations.delete(consumerId);
    const generation = ++this.generationCounter;
    this.generations.set(consumerId, generation);
    return generation;
  }

  isAuthoritative(session: DesktopSupervisorDeliverySession): boolean {
    return this.authoritativeSessions.get(session.consumerId) === session && !session.closed;
  }

  private sessionKey(consumerId: string, generation: number): string {
    return `${consumerId}:${generation}`;
  }
}

export class DesktopSupervisorDelivery extends ServiceMap.Service<
  DesktopSupervisorDelivery,
  DesktopSupervisorDeliveryShape
>()("bigbud/DesktopSupervisorDelivery") {}
