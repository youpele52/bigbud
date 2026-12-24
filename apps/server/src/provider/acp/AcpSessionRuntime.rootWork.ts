/**
 * What the adapter needs to know about the root session's own work when it ends a turn the
 * agent started itself (`AcpProviderTurns.ts`): running tool calls, and the open reply segment.
 *
 * @module AcpSessionRuntime.rootWork
 */
import { Deferred, Effect, Queue, Ref, Stream } from "effect";

import type { AcpParsedSessionEvent, AcpToolCallState } from "./AcpRuntimeModel.ts";
import {
  closeActiveAssistantSegment,
  type AcpAssistantSegmentState,
} from "./AcpSessionRuntime.sessionUpdate.ts";

/** Longest wait for the event consumer; a stopped consumer must not hold a turn open. */
const DRAIN_TIMEOUT = "2 seconds";

interface Barrier {
  /** The consumer handled every event queued before the barrier. */
  readonly reached: Deferred.Deferred<void>;
  /** The consumer takes no later event until this completes. */
  readonly release: Deferred.Deferred<void>;
}

const barriers = new WeakMap<AcpParsedSessionEvent, Barrier>();

/**
 * The runtime's event stream. One element per pull, so reaching a barrier means the consumer
 * finished every event queued before it. Barriers never leave the stream.
 */
export function acpEventStream(
  queue: Queue.Queue<AcpParsedSessionEvent>,
): Stream.Stream<AcpParsedSessionEvent> {
  return Stream.fromQueue(queue).pipe(
    Stream.rechunk(1),
    Stream.filterEffect((event) => {
      const barrier = barriers.get(event);
      return barrier
        ? Deferred.succeed(barrier.reached, undefined).pipe(
            Effect.andThen(Deferred.await(barrier.release)),
            Effect.as(false),
          )
        : Effect.succeed(true);
    }),
  );
}

export interface AcpRootWork {
  /** True while a root tool call that was active since the last prompt returned is running. */
  readonly hasOpenToolCalls: Effect.Effect<boolean>;
  /**
   * Completes the open reply segment, waits until the consumer handled everything queued, then
   * runs `settle`. Events queued meanwhile are handled only after `settle` finished.
   */
  readonly endAssistantSegment: <A, E, R>(settle: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /**
   * Forgets the running tool calls, which may never report an end (a returned prompt or
   * `session/cancel`). A call that reports again counts again.
   */
  readonly abandonToolCalls: Effect.Effect<void>;
}

export function makeAcpRootWork(input: {
  readonly queue: Queue.Queue<AcpParsedSessionEvent>;
  readonly assistantSegmentRef: Ref.Ref<AcpAssistantSegmentState>;
  readonly toolCallsRef: Ref.Ref<Map<string, AcpToolCallState>>;
}): AcpRootWork {
  // Every tool update stores a new state object, so identity tells whether a call reported since.
  let abandoned = new Map<string, AcpToolCallState>();
  return {
    hasOpenToolCalls: Ref.get(input.toolCallsRef).pipe(
      Effect.map((calls) => [...calls].some(([id, call]) => abandoned.get(id) !== call)),
    ),
    abandonToolCalls: Ref.get(input.toolCallsRef).pipe(
      Effect.map((calls) => {
        abandoned = new Map(calls);
      }),
    ),
    endAssistantSegment: <A, E, R>(settle: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const barrier: Barrier = {
          reached: Deferred.makeUnsafe<void>(),
          release: Deferred.makeUnsafe<void>(),
        };
        // Any tag works: the stream recognises the object itself and drops it.
        const marker: AcpParsedSessionEvent = { _tag: "OutOfTurnActivity" };
        barriers.set(marker, barrier);
        // The offers block on a full queue, so they share the drain's time limit.
        const drain = closeActiveAssistantSegment(input).pipe(
          Effect.andThen(Queue.offer(input.queue, marker)),
          Effect.andThen(Deferred.await(barrier.reached)),
          // Callers close turns uninterruptibly; the time limit must still apply.
          Effect.interruptible,
          Effect.timeoutOption(DRAIN_TIMEOUT),
        );
        return drain.pipe(
          Effect.andThen(settle),
          Effect.ensuring(Deferred.succeed(barrier.release, undefined)),
        );
      }),
  };
}

/** The runtime's `prompt` and `cancel`, forgetting the tool calls they leave behind. */
export function bindAcpRootWork<P, A, E, R, B, E2, R2>(
  rootWork: AcpRootWork,
  methods: {
    readonly prompt: (payload: P) => Effect.Effect<A, E, R>;
    readonly cancel: Effect.Effect<B, E2, R2>;
  },
) {
  return {
    prompt: (payload: P) =>
      methods.prompt(payload).pipe(Effect.ensuring(rootWork.abandonToolCalls)),
    cancel: rootWork.abandonToolCalls.pipe(Effect.andThen(methods.cancel)),
  };
}
