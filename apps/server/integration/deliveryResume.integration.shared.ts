/**
 * Drives the real WebSocket delivery stream (`makeOrchestrationDeliveryStream`) and the real
 * delivery coordinator against a real SQLite event store, the way the renderer does: apply each
 * batch, acknowledge it, and resubscribe from the last acknowledged sequence after a drop.
 */
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@bigbud/contracts";
import type { OrchestrationDeliveryStreamItem } from "@bigbud/contracts/orchestration/orchestration.delivery.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import { Effect, Fiber, Layer, ManagedRuntime, PubSub, Stream } from "effect";

import { DesktopSupervisorDeliveryCoordinator } from "../src/desktop-supervisor/desktopSupervisorDelivery.ts";
import type { OrchestrationEngineShape } from "../src/orchestration/Services/OrchestrationEngine.ts";
import { OrchestrationEventStoreLive } from "../src/persistence/Layers/OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "../src/persistence/Layers/Sqlite.ts";
import { OrchestrationEventStore } from "../src/persistence/Services/OrchestrationEventStore.ts";
import { makeOrchestrationDeliveryStream } from "../src/ws/wsOrchestrationDelivery.ts";

const NOW = "2026-11-28T00:00:00.000Z";
const TAKE_TIMEOUT_MS = 15_000;
export const RESUME_PROJECT_ID = ProjectId.makeUnsafe("project-delivery-resume");
export const RESUME_THREAD_ID = ThreadId.makeUnsafe("thread-delivery-resume");

type UnsequencedEvent = Omit<OrchestrationEvent, "sequence">;
type Lifecycle = Extract<OrchestrationDeliveryStreamItem, { type: "lifecycle" }>;
type Recovery = Extract<OrchestrationDeliveryStreamItem, { type: "recovery" }>;

export function directCoordinator() {
  return new DesktopSupervisorDeliveryCoordinator({
    mode: "direct-unmanaged",
    reasonCode: "standalone",
  });
}

/** One streamed assistant chunk; `streaming: false` with empty text settles the message. */
export function assistantChunk(index: number, text: string, streaming = true): UnsequencedEvent {
  return {
    type: "thread.message-sent",
    eventId: EventId.makeUnsafe(`event-resume-chunk-${index}`),
    aggregateKind: "thread",
    aggregateId: RESUME_THREAD_ID,
    occurredAt: NOW,
    commandId: CommandId.makeUnsafe(`command-resume-chunk-${index}`),
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload: {
      threadId: RESUME_THREAD_ID,
      messageId: MessageId.makeUnsafe("message-resume-assistant"),
      role: "assistant",
      text,
      turnId: null,
      streaming,
      createdAt: NOW,
      updatedAt: NOW,
    },
  } as UnsequencedEvent;
}

/** A real in-memory event store plus a live bus, shaped like the engine for the delivery stream. */
export async function makeStoreBackedEngine() {
  const runtime = ManagedRuntime.make(
    Layer.fresh(OrchestrationEventStoreLive.pipe(Layer.provideMerge(SqlitePersistenceMemory))),
  );
  const eventStore = await runtime.runPromise(Effect.service(OrchestrationEventStore));
  const live = await Effect.runPromise(PubSub.unbounded<OrchestrationEvent>());
  let latestSequence = 0;
  const engine = {
    getReadModel: () => Effect.sync(() => ({ snapshotSequence: latestSequence })),
    readEvents: (fromSequenceExclusive: number) =>
      eventStore.readFromSequence(fromSequenceExclusive),
    readReplay: (fromSequenceExclusive: number, limit?: number) =>
      eventStore.readReplay(fromSequenceExclusive, limit),
    streamDomainEvents: Stream.fromPubSub(live),
  } as unknown as OrchestrationEngineShape;
  /** Commits while no consumer is attached; only replay can deliver it. */
  const append = async (event: UnsequencedEvent) => {
    const saved = await runtime.runPromise(eventStore.append(event as never));
    latestSequence = saved.sequence;
    return saved;
  };
  /** Commits and publishes to attached consumers, like the engine's live tail. */
  const commit = async (event: UnsequencedEvent) => {
    const saved = await append(event);
    await Effect.runPromise(PubSub.publish(live, saved));
    return saved;
  };
  return {
    runtime,
    eventStore,
    engine,
    append,
    commit,
    latestSequence: () => latestSequence,
    dispose: () => runtime.dispose(),
  };
}

/** One renderer window's delivery consumer: applies, acknowledges, and records what it saw. */
export function openDeliveryClient(input: {
  readonly engine: OrchestrationEngineShape;
  readonly coordinator: DesktopSupervisorDeliveryCoordinator;
  readonly consumerId: string;
  readonly appliedSequence: number;
}) {
  const queued: OrchestrationDeliveryStreamItem[] = [];
  const takers: Array<(item: OrchestrationDeliveryStreamItem) => void> = [];
  const events: OrchestrationEvent[] = [];
  const lifecycles: Lifecycle[] = [];
  const recoveries: Recovery[] = [];
  const serverEpochs = new Set<string>();
  let applied = input.appliedSequence;

  const fiber = Effect.runFork(
    Effect.scoped(
      Effect.gen(function* () {
        const stream = yield* makeOrchestrationDeliveryStream({
          consumerId: input.consumerId,
          appliedSequence: input.appliedSequence,
          orchestrationEngine: input.engine,
          delivery: input.coordinator,
        });
        yield* Stream.runForEach(stream, (item) =>
          Effect.sync(() => {
            const taker = takers.shift();
            if (taker) taker(item);
            else queued.push(item);
          }),
        );
      }),
    ),
  );

  const take = () => {
    const item = queued.shift();
    if (item) return Promise.resolve(item);
    return new Promise<OrchestrationDeliveryStreamItem>((resolve, reject) => {
      const timeout = setTimeout(() => {
        takers.splice(takers.indexOf(settle), 1);
        const states = lifecycles.map((item) => item.state).join(",");
        reject(new Error(`no delivery item for ${input.consumerId} after ${applied} [${states}]`));
      }, TAKE_TIMEOUT_MS);
      const settle = (next: OrchestrationDeliveryStreamItem) => {
        clearTimeout(timeout);
        resolve(next);
      };
      takers.push(settle);
    });
  };

  const handle = async (item: OrchestrationDeliveryStreamItem) => {
    if (item.type === "lifecycle") {
      lifecycles.push(item);
      return;
    }
    if (item.type === "recovery") {
      recoveries.push(item);
      return;
    }
    serverEpochs.add(item.serverEpoch);
    for (const event of item.events) if (event.sequence > applied) events.push(event);
    const last = item.events.at(-1)!.sequence;
    const result = await input.coordinator.acknowledge({
      batchId: item.batchId,
      consumerId: item.consumerId,
      consumerGeneration: item.consumerGeneration,
      receivedThroughSequence: last,
      appliedThroughSequence: last,
      applicationDurationMs: 1,
    });
    if (!result.accepted || result.fenced) throw new Error(`batch ${item.batchId} was fenced`);
    applied = result.acknowledgedSequence;
  };

  return {
    events,
    lifecycles,
    recoveries,
    serverEpochs,
    applied: () => applied,
    /** Applies and acknowledges until `predicate` holds for the item just handled. */
    async until(predicate: (item: OrchestrationDeliveryStreamItem) => boolean) {
      for (;;) {
        const item = await take();
        await handle(item);
        if (predicate(item)) return item;
      }
    },
    applyThrough(sequence: number) {
      return this.until(() => applied >= sequence);
    },
    /** Answers a baseline request the way the bounded bootstrap does, then waits for `live`. */
    async acknowledgeBaseline(recovery: Recovery, appliedProjectionSequence: number) {
      const result = await input.coordinator.acknowledgeBaseline({
        recoveryId: recovery.recoveryId,
        consumerId: recovery.consumerId,
        consumerGeneration: recovery.consumerGeneration,
        serverEpoch: recovery.serverEpoch,
        appliedProjectionSequence,
        applicationDurationMs: 1,
      });
      if (result.accepted && !result.fenced) applied = result.acknowledgedSequence;
      return result;
    },
    /** The socket dropped: the stream's scope closes and the server session ends. */
    drop: () => Effect.runPromise(Fiber.interrupt(fiber)),
  };
}

export const isLive = (item: OrchestrationDeliveryStreamItem) =>
  item.type === "lifecycle" && item.state === "live";
export const isRecovery = (item: OrchestrationDeliveryStreamItem) => item.type === "recovery";

/** Delivered sequences are gap-free, duplicate-free, and start right after `from`. */
export function contiguousFrom(from: number, events: ReadonlyArray<OrchestrationEvent>) {
  return events.every((event, index) => event.sequence === from + index + 1);
}
