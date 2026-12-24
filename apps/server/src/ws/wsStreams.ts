import { Deferred, Effect, Queue, Ref, Stream } from "effect";
import type { Scope } from "effect";
import {
  KeybindingsConfigError,
  type OrchestrationEvent,
  type ProviderRuntimeEvent,
  type ServerDiscoveryCatalog,
  type ServerProvider,
  type ServerSettings,
  ServerSettingsError,
  type ServerConfig,
  type ServerConfigIssue,
  type ThinkingActivityDeltaEvent,
} from "@bigbud/contracts";
import type { OrchestrationEventStoreError } from "../persistence/Errors";
import type { OrchestrationDeliveryLiveCapture } from "../orchestration/Services/OrchestrationEngine.ts";
import {
  isThinkingStreamKind,
  thinkingActivityIdFromRuntimeEvent,
} from "../orchestration/thinkingActivity";
import { resolveTextGenByProbeStatus } from "./wsSettingsResolver";
import { validateServerConfigEvent } from "./wsConfigDiagnostics";
import { boundThinkingDeltaBacklog } from "./thinkingDeltaBacklog";

export const ORDERED_ORCHESTRATION_PENDING_CAPACITY = 2_000;

export function makeOrderedOrchestrationDomainEventStream(input: {
  readonly orchestrationEngine: {
    getReadModel: () => Effect.Effect<{ readonly snapshotSequence: number }>;
    readEvents: (
      fromSequenceExclusive: number,
    ) => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError>;
    streamDomainEvents: Stream.Stream<OrchestrationEvent>;
    openDeliveryLiveCapture?: (
      capacity?: number,
      maxBytes?: number,
    ) => Effect.Effect<OrchestrationDeliveryLiveCapture, never, Scope.Scope>;
  };
  readonly nonBlockingLiveCapacity?: number;
  readonly pendingSequenceCapacity?: number;
}) {
  return Effect.gen(function* () {
    const engineCapture =
      input.nonBlockingLiveCapacity && input.orchestrationEngine.openDeliveryLiveCapture
        ? yield* input.orchestrationEngine.openDeliveryLiveCapture(input.nonBlockingLiveCapacity)
        : null;
    const liveOverflow = engineCapture === null ? yield* Deferred.make<void>() : null;
    const liveEventQueue =
      engineCapture === null
        ? yield* input.nonBlockingLiveCapacity
            ? Queue.dropping<OrchestrationEvent>(input.nonBlockingLiveCapacity)
            : Queue.bounded<OrchestrationEvent>(2_000)
        : null;
    if (liveEventQueue !== null && liveOverflow !== null) {
      yield* Stream.runForEach(input.orchestrationEngine.streamDomainEvents, (event) =>
        Queue.offer(liveEventQueue, event).pipe(
          Effect.flatMap((accepted) =>
            accepted
              ? Effect.void
              : Deferred.succeed(liveOverflow, undefined).pipe(Effect.andThen(Effect.interrupt)),
          ),
        ),
      ).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
    }

    const snapshot = yield* input.orchestrationEngine.getReadModel();
    const fromSequenceExclusive = snapshot.snapshotSequence;
    const replayEvents: Array<OrchestrationEvent> = yield* Stream.runCollect(
      input.orchestrationEngine.readEvents(fromSequenceExclusive),
    ).pipe(
      Effect.map((events) => Array.from(events)),
      Effect.orDie,
    );
    const replayStream = Stream.fromIterable(replayEvents);
    const liveStream =
      engineCapture?.stream ?? Stream.fromQueue(liveEventQueue as Queue.Queue<OrchestrationEvent>);
    const replayAndLive = Stream.merge(replayStream, liveStream);
    const source =
      input.nonBlockingLiveCapacity && liveOverflow !== null
        ? Stream.merge(
            replayAndLive,
            Stream.fromEffect(
              Deferred.await(liveOverflow).pipe(
                Effect.andThen(
                  Effect.die(new Error("orchestration delivery live capture overflowed")),
                ),
              ),
            ),
          )
        : replayAndLive;
    type SequenceState = {
      readonly nextSequence: number;
      readonly pendingBySequence: Map<number, OrchestrationEvent>;
    };
    const state = yield* Ref.make<SequenceState>({
      nextSequence: fromSequenceExclusive + 1,
      pendingBySequence: new Map<number, OrchestrationEvent>(),
    });
    const pendingSequenceCapacity =
      input.pendingSequenceCapacity ?? ORDERED_ORCHESTRATION_PENDING_CAPACITY;

    const ordered = source.pipe(
      Stream.mapEffect((event) =>
        Ref.modify(state, ({ nextSequence, pendingBySequence }) => {
          if (event.sequence < nextSequence || pendingBySequence.has(event.sequence)) {
            return [
              Effect.succeed([] as Array<OrchestrationEvent>),
              { nextSequence, pendingBySequence },
            ];
          }
          if (
            pendingBySequence.size >= pendingSequenceCapacity &&
            event.sequence !== nextSequence
          ) {
            return [
              Effect.die(new Error("orchestration ordered event pending buffer overflowed")),
              { nextSequence, pendingBySequence },
            ];
          }

          const updatedPending = new Map(pendingBySequence);
          updatedPending.set(event.sequence, event);

          const emit: Array<OrchestrationEvent> = [];
          let expected = nextSequence;
          for (;;) {
            const expectedEvent = updatedPending.get(expected);
            if (!expectedEvent) break;
            emit.push(expectedEvent);
            updatedPending.delete(expected);
            expected += 1;
          }

          return [
            Effect.succeed(emit),
            { nextSequence: expected, pendingBySequence: updatedPending },
          ];
        }).pipe(Effect.flatten),
      ),
      Stream.flatMap((events) => Stream.fromIterable(events)),
    );
    return liveEventQueue === null
      ? ordered
      : ordered.pipe(Stream.ensuring(Queue.shutdown(liveEventQueue)));
  });
}

export function makeServerConfigUpdateStream(input: {
  readonly loadServerConfig: Effect.Effect<
    ServerConfig,
    KeybindingsConfigError | ServerSettingsError
  >;
  readonly keybindings: {
    readonly getSnapshot: Effect.Effect<
      {
        readonly keybindings: ServerConfig["keybindings"];
        readonly issues: readonly ServerConfigIssue[];
      },
      KeybindingsConfigError
    >;
    readonly openChanges: Effect.Effect<
      Stream.Stream<{
        readonly keybindings: ServerConfig["keybindings"];
        readonly issues: readonly ServerConfigIssue[];
      }>,
      never,
      Scope.Scope
    >;
  };
  readonly fullAuthority?: boolean;
  readonly providerRegistry: {
    openChanges: Effect.Effect<Stream.Stream<ReadonlyArray<ServerProvider>>, never, Scope.Scope>;
    getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  };
  readonly discoveryRegistry: {
    streamChanges: Stream.Stream<ServerDiscoveryCatalog>;
  };
  readonly serverSettings: {
    streamChanges: Stream.Stream<ServerSettings>;
  };
}) {
  return Effect.gen(function* () {
    // Acquire before loading the snapshot, not when the returned stream is consumed.
    const providerChanges = yield* input.providerRegistry.openChanges;
    const keybindingsChanges = yield* input.keybindings.openChanges;
    const keybindingsRevision = yield* Ref.make(0);
    const fullAuthority = input.fullAuthority !== false;
    const keybindingsUpdates = keybindingsChanges.pipe(
      Stream.mapEffect(() =>
        input.keybindings.getSnapshot.pipe(
          Effect.flatMap((snapshot) =>
            Ref.updateAndGet(keybindingsRevision, (revision) => revision + 1).pipe(
              Effect.map((revision) => ({
                version: 1 as const,
                type: "keybindingsUpdated" as const,
                payload: {
                  issues: snapshot.issues,
                  ...(fullAuthority
                    ? {
                        keybindings: snapshot.keybindings,
                        keybindingsRevision: revision,
                      }
                    : {}),
                },
              })),
            ),
          ),
        ),
      ),
    );
    const providerStatuses = providerChanges.pipe(
      // Buffered payloads may predate the snapshot. Read authoritative state instead.
      Stream.mapEffect(() => input.providerRegistry.getProviders),
      Stream.map((providers) => ({
        version: 1 as const,
        type: "providerStatuses" as const,
        payload: { providers },
      })),
    );
    const settingsUpdates = input.serverSettings.streamChanges.pipe(
      Stream.mapEffect((rawSettings) =>
        input.providerRegistry.getProviders.pipe(
          Effect.map((providers) => resolveTextGenByProbeStatus(rawSettings, providers)),
          Effect.map((settings) => ({
            version: 1 as const,
            type: "settingsUpdated" as const,
            payload: { settings },
          })),
        ),
      ),
    );
    const discoveryUpdates = input.discoveryRegistry.streamChanges.pipe(
      Stream.map((discovery) => ({
        version: 1 as const,
        type: "discoveryUpdated" as const,
        payload: { discovery },
      })),
    );
    const config = yield* input.loadServerConfig;
    const { keybindingsRevision: _revision, ...configWithoutRevision } = config;
    void _revision;
    const snapshotConfig = fullAuthority
      ? { ...config, keybindingsRevision: 0, keybindingsEditable: true }
      : { ...configWithoutRevision, keybindingsEditable: false };

    return Stream.concat(
      Stream.make({
        version: 1 as const,
        type: "snapshot" as const,
        config: snapshotConfig,
      }),
      Stream.merge(
        keybindingsUpdates,
        Stream.merge(providerStatuses, Stream.merge(settingsUpdates, discoveryUpdates)),
      ),
    ).pipe(Stream.mapEffect(validateServerConfigEvent));
  });
}

export function makeThinkingActivityDeltaStream(input: {
  readonly providerService: {
    readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;
  };
  readonly serverSettings: {
    readonly getSettings: Effect.Effect<
      Pick<ServerSettings, "enableThinkingStreaming">,
      ServerSettingsError
    >;
  };
}) {
  return Effect.gen(function* () {
    const settings = yield* input.serverSettings.getSettings.pipe(
      Effect.catch((error) =>
        Effect.logWarning("thinking activity delta stream disabled: failed to load settings", {
          error,
        }).pipe(Effect.as({ enableThinkingStreaming: false })),
      ),
    );
    if (!settings.enableThinkingStreaming) {
      return Stream.empty;
    }

    // Bounded per client (F-B1): a slow client drops preview deltas, never the shared PubSub.
    return boundThinkingDeltaBacklog(
      input.providerService.streamEvents.pipe(
        Stream.flatMap((event) =>
          event.type === "content.delta" && isThinkingStreamKind(event.payload.streamKind)
            ? Stream.succeed({
                type: "delta" as const,
                threadId: event.threadId,
                activityId: thinkingActivityIdFromRuntimeEvent({
                  threadId: event.threadId,
                  turnId: event.turnId,
                  itemId: event.itemId,
                  streamKind: event.payload.streamKind,
                }),
                turnId: event.turnId ?? null,
                provider: event.provider,
                streamKind: event.payload.streamKind,
                delta: event.payload.delta,
                createdAt: event.createdAt,
              } satisfies ThinkingActivityDeltaEvent)
            : Stream.empty,
        ),
      ),
    );
  });
}
