/**
 * PiAdapterLive — thin Effect Layer shell.
 *
 * Wires Effect services and delegates Pi session lifecycle and RPC stream
 * mapping to the focused split modules.
 *
 * @module PiAdapterLive
 */
import { EventId, ThreadId, TurnId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { Effect, Layer, Queue, Stream } from "effect";

import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { PiAdapter, type PiAdapterShape } from "../../Services/Pi/Adapter.ts";
import { unavailableActiveTurnInspection } from "../../providerActiveTurnInspection.ts";
import { makeEventNdjsonLogger } from "../EventNdjsonLogger.ts";
import { withIsolatedPi } from "./Adapter.destination.session.ts";
import { makePiAdapterMethods } from "./Adapter.methods.ts";
import { makeHandleProcessExit, makeHandleStdoutEvent } from "./Adapter.stream.ts";
import {
  type ActivePiSession,
  PROVIDER,
  type PiAdapterLiveOptions,
  type PiSyntheticEventFn,
} from "./Adapter.types.ts";
import { eventBase } from "./Adapter.utils.ts";

import { PROVIDER_SUBAGENT_CAPABILITIES } from "../../providerSubagents.capabilities.ts";
import { makeProviderAdapterEventQueue } from "../../providerEventQueueBounds.ts";
import { nextUUIDv4 } from "@bigbud/shared/Uuid";
export type { PiAdapterLiveOptions } from "./Adapter.types.ts";

export const makePiAdapter = Effect.fn("makePiAdapter")(function* (options?: PiAdapterLiveOptions) {
  const serverConfig = yield* ServerConfig;
  const serverSettings = yield* ServerSettingsService;
  const services = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(services);

  const nativeEventLogger =
    options?.nativeEventLogger ??
    (options?.nativeEventLogPath !== undefined
      ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, {
          stream: "native",
        })
      : undefined);

  const sessions = new Map<ThreadId, ActivePiSession>();
  const runtimeEventQueue = yield* makeProviderAdapterEventQueue<ProviderRuntimeEvent>();
  const nextEventId = Effect.map(nextUUIDv4, (id) => EventId.make(id));

  const makeEventStamp = () =>
    Effect.all({
      eventId: nextEventId,
      createdAt: Effect.sync(() => new Date().toISOString()),
    });

  const emit = (events: ReadonlyArray<ProviderRuntimeEvent>) =>
    Queue.offerAll(runtimeEventQueue, events).pipe(Effect.asVoid);

  const writeNativeEvent = Effect.fn("writeNativeEvent")(function* (
    threadId: ThreadId,
    event: unknown,
  ) {
    if (!nativeEventLogger) {
      return;
    }

    yield* nativeEventLogger.write(
      {
        observedAt: new Date().toISOString(),
        event,
      },
      threadId,
    );
  });

  const makeSyntheticEvent = (<TType extends ProviderRuntimeEvent["type"]>(
    threadId: ThreadId,
    sessionEpoch: number,
    type: TType,
    payload: Extract<ProviderRuntimeEvent, { type: TType }>["payload"],
    extra?: { turnId?: TurnId; itemId?: string; requestId?: string },
  ): Effect.Effect<Extract<ProviderRuntimeEvent, { type: TType }>> =>
    Effect.gen(function* () {
      const stamp = yield* makeEventStamp();
      return {
        ...eventBase({
          eventId: stamp.eventId,
          createdAt: stamp.createdAt,
          threadId,
          sessionEpoch,
          ...(extra?.turnId ? { turnId: extra.turnId } : {}),
          ...(extra?.itemId ? { itemId: extra.itemId } : {}),
          ...(extra?.requestId ? { requestId: extra.requestId } : {}),
          raw: {
            source: "pi.rpc.synthetic",
            payload,
          },
        }),
        type,
        payload,
      } as Extract<ProviderRuntimeEvent, { type: TType }>;
    })) as PiSyntheticEventFn;

  const handleProcessExit = makeHandleProcessExit({
    emit,
    makeSyntheticEvent,
    sessions,
  });
  const handleStdoutEvent = makeHandleStdoutEvent({
    emit,
    makeEventStamp,
    makeSyntheticEvent,
    runPromise,
    sessions,
    writeNativeEvent,
  });

  const methods = makePiAdapterMethods({
    ...(options?.remoteWorkspaceReadinessProbe
      ? { remoteWorkspaceReadinessProbe: options.remoteWorkspaceReadinessProbe }
      : {}),
    attachmentsDir: serverConfig.attachmentsDir,
    stateDir: serverConfig.stateDir,
    host: serverConfig.host,
    port: serverConfig.port,
    emit,
    handleProcessExit,
    handleStdoutEvent,
    makeSyntheticEvent,
    runPromise,
    serverSettings,
    sessions,
  });

  const ordinary = {
    inspectActiveTurn: unavailableActiveTurnInspection(PROVIDER),
    provider: PROVIDER,
    capabilities: {
      sessionModelSwitch: "in-session",
      subagents: PROVIDER_SUBAGENT_CAPABILITIES.pi,
      supportsSteer: true,
      turnControl: {
        nativeSteer: true,
        interruptTarget: "current-session",
        activeTurnInspection: "unavailable",
        continuation: true,
      },
    },
    ...methods,
    get streamEvents() {
      return Stream.fromQueue(runtimeEventQueue);
    },
  } satisfies PiAdapterShape;
  return yield* withIsolatedPi(ordinary, {
    emit,
    hasOrdinarySession: (threadId) => sessions.has(threadId),
  });
});

export const PiAdapterLive = Layer.effect(PiAdapter, makePiAdapter());

export function makePiAdapterLive(options?: PiAdapterLiveOptions) {
  return Layer.effect(PiAdapter, makePiAdapter(options));
}
