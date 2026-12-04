import { describe, expect, it, vi } from "vitest";
import type { OrchestrationDeliveryLifecycle } from "@bigbud/contracts/orchestration/orchestration.delivery.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";

import { DesktopSupervisorDeliveryCoordinator } from "./desktopSupervisorDelivery.ts";
import {
  DESKTOP_SUPERVISOR_LINK_RECONNECT_REASON,
  DESKTOP_SUPERVISOR_LINK_RECOVERED_REASON,
  DESKTOP_SUPERVISOR_LINK_SUSPECT_REASON,
  DesktopSupervisorLinkMonitor,
} from "./desktopSupervisorDelivery.link.ts";
import type { DesktopSupervisorDeliverySession } from "./desktopSupervisorDelivery.session.ts";
import type { DesktopSupervisorOwner } from "./desktopSupervisorDelivery.types.ts";
import type {
  DesktopSupervisorEventBatch,
  DesktopSupervisorFrame,
  DesktopSupervisorLinkState,
} from "./desktopSupervisorProtocol.ts";

type FrameListener = (frame: DesktopSupervisorFrame) => boolean | void;
type Subscription = Awaited<ReturnType<DesktopSupervisorDeliveryCoordinator["open"]>>;

function owner() {
  const listeners = new Set<FrameListener>();
  const failures = new Set<(error: Error) => void>();
  const value: DesktopSupervisorOwner = {
    attach: vi.fn(async (input) => input.appliedSequence),
    detach: vi.fn(async () => undefined),
    enqueue: vi.fn(async (batch: DesktopSupervisorEventBatch) => ({
      type: "eventBatch" as const,
      value: batch,
    })),
    acknowledge: vi.fn(async (ack) => ack.appliedThroughSequence),
    installBaseline: vi.fn(async (baseline) => baseline.appliedProjectionSequence),
    heartbeat: vi.fn(async (monotonicMillis) => ({
      type: "heartbeat" as const,
      value: { monotonicMillis },
    })),
    onFailure: vi.fn((listener: (error: Error) => void) => {
      failures.add(listener);
      return () => failures.delete(listener);
    }),
    onFrame: vi.fn((listener: FrameListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    close: vi.fn(async () => undefined),
  };
  const push = (frame: DesktopSupervisorFrame) =>
    [...listeners].map((listener) => listener(frame)).some((consumed) => consumed === true);
  const pushLink = (linkState: DesktopSupervisorLinkState, linkSilenceMs = 15_000) =>
    push({ type: "metricsSnapshot", value: { linkState, linkSilenceMs } });
  const fail = (error: Error) => {
    for (const listener of failures) listener(error);
  };
  return { value, push, pushLink, fail };
}

const emptyReplay = async () => ({
  requestedFromSequenceExclusive: 0,
  retainedFromSequenceExclusive: 0,
  earliestAvailableSequence: null,
  latestSequence: 0,
  availability: "available" as const,
  complete: true,
  events: [],
});

async function takeLifecycle(subscription: Subscription): Promise<OrchestrationDeliveryLifecycle> {
  for (;;) {
    const item = await subscription.take();
    if (!item) throw new Error("delivery subscription closed before a lifecycle event");
    if (item.type === "lifecycle") return item;
  }
}

async function takeUntil(subscription: Subscription, state: string) {
  const seen: OrchestrationDeliveryLifecycle[] = [];
  for (;;) {
    const lifecycle = await takeLifecycle(subscription);
    seen.push(lifecycle);
    if (lifecycle.state === state) return seen;
  }
}

function threadEvent(sequence: number): OrchestrationEvent {
  return {
    sequence,
    eventId: `event-link-${sequence}`,
    aggregateKind: "thread",
    aggregateId: "thread-link",
    occurredAt: "2026-11-28T00:00:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "thread.pinned",
    payload: { threadId: "thread-link" },
  } as OrchestrationEvent;
}

async function takeBatch(subscription: Subscription) {
  for (;;) {
    const item = await subscription.take();
    if (!item) throw new Error("delivery subscription closed before a batch");
    if (item.type === "batch") return item;
  }
}

async function liveSupervisorSession() {
  const owners = [owner(), owner()];
  let started = 0;
  const log = vi.fn();
  const coordinator = new DesktopSupervisorDeliveryCoordinator(
    { mode: "supervisor", binaryPath: "/fixture/supervisor" },
    async () => owners[Math.min(started++, owners.length - 1)]!.value,
  );
  coordinator.deliveryLog = log;
  const subscription = await coordinator.open({
    consumerId: "consumer-link",
    appliedSequence: 0,
    readReplay: emptyReplay,
  });
  await takeUntil(subscription, "live");
  return { coordinator, subscription, owners, log, started: () => started };
}

describe("DesktopSupervisorDelivery owner-link health", () => {
  it("tells the renderer it is reconnecting as soon as the supervisor link is suspect", async () => {
    const { coordinator, subscription, owners, log } = await liveSupervisorSession();
    const first = owners[0]!;

    expect(first.pushLink("suspect")).toBe(true);
    const suspect = await takeLifecycle(subscription);
    expect(suspect).toMatchObject({
      route: "supervisor",
      state: "reconnecting",
      reasonCode: DESKTOP_SUPERVISOR_LINK_SUSPECT_REASON,
    });
    expect(coordinator.link.linkState).toBe("suspect");
    first.pushLink("suspect");

    first.pushLink("live", 0);
    const recovered = await takeLifecycle(subscription);
    expect(recovered).toMatchObject({
      state: "live",
      reasonCode: DESKTOP_SUPERVISOR_LINK_RECOVERED_REASON,
    });
    expect(first.value.close).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("desktop supervisor link state changed", {
      previous: "unspecified",
      state: "suspect",
      silenceMs: 15_000,
    });
    await coordinator.close();
  });

  it("restarts the supervisor and reattaches an idle session on ForceReconnect", async () => {
    const { coordinator, subscription, owners, started } = await liveSupervisorSession();
    const [first, second] = [owners[0]!, owners[1]!];

    first.pushLink("suspect");
    await takeLifecycle(subscription);
    first.pushLink("reconnecting", 20_000);

    const recovery = await takeUntil(subscription, "live");
    expect(recovery[0]).toMatchObject({ reasonCode: DESKTOP_SUPERVISOR_LINK_RECONNECT_REASON });
    expect(first.value.close).toHaveBeenCalledWith("connection_invalidated");
    expect(started()).toBe(2);
    expect(second.value.attach).toHaveBeenCalledTimes(1);
    expect(coordinator.link.linkState).toBe("unspecified");
    await coordinator.close();
  });

  it("restarts a warned idle session when the client fails before a reconnect request", async () => {
    const { coordinator, subscription, owners, started } = await liveSupervisorSession();
    const first = owners[0]!;
    first.pushLink("suspect");
    await takeLifecycle(subscription);

    first.fail(new Error("heartbeat timed out"));
    const recovery = await takeUntil(subscription, "live");
    expect(recovery[0]).toMatchObject({ reasonCode: DESKTOP_SUPERVISOR_LINK_RECONNECT_REASON });
    expect(started()).toBe(2);
    expect(owners[1]!.value.attach).toHaveBeenCalledTimes(1);
    await coordinator.close();
  });

  it("lets a session with a batch in flight recover through its own run loop", async () => {
    const { coordinator, subscription, owners } = await liveSupervisorSession();
    const [first, second] = [owners[0]!, owners[1]!];
    expect(await subscription.offer(threadEvent(1))).toBe(true);
    await takeBatch(subscription);

    first.pushLink("reconnecting", 20_000);
    const recovery = await takeUntil(subscription, "live");
    expect(recovery.filter((lifecycle) => lifecycle.state === "live")).toHaveLength(1);
    const redelivered = await takeBatch(subscription);
    expect(redelivered.events.map((event) => event.sequence)).toEqual([1]);
    expect(second.value.attach).toHaveBeenCalledTimes(1);
    await coordinator.close();
  });

  it("consumes snapshots from replaced clients and older supervisors without acting", async () => {
    const { coordinator, subscription, owners } = await liveSupervisorSession();
    const first = owners[0]!;

    expect(first.push({ type: "metricsSnapshot" })).toBe(true);
    expect(coordinator.link.linkState).toBe("unspecified");

    first.pushLink("reconnecting");
    await takeUntil(subscription, "live");
    const second = owners[1]!;
    expect(first.pushLink("suspect")).toBe(true);
    expect(coordinator.link.linkState).toBe("unspecified");
    expect(second.value.close).not.toHaveBeenCalled();
    await coordinator.close();
  });

  it("forgets warned sessions once they close", () => {
    const client = owner().value;
    const session = {
      closed: false,
      route: "supervisor",
      isAttachedTo: () => true,
      emitLifecycle: vi.fn(async () => undefined),
      requestRecovery: vi.fn(),
    };
    const monitor = new DesktopSupervisorLinkMonitor({
      sessions: () => [session as unknown as DesktopSupervisorDeliverySession],
      forceReconnect: vi.fn(),
      log: vi.fn(),
    });
    monitor.observe({ type: "metricsSnapshot", value: { linkState: "suspect" } }, client);
    expect(session.emitLifecycle).toHaveBeenCalledTimes(1);
    session.closed = true;
    monitor.reset();
    expect(session.requestRecovery).not.toHaveBeenCalled();
  });
});
