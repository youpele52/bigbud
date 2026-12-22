import type { ProviderRuntimeEvent, ThreadId } from "@bigbud/contracts";
import { Context, Effect, Layer, Queue, Schema, Stream } from "effect";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import {
  ProviderAdapterRequestError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
  type ProviderAdapterError,
} from "../../Errors.ts";
import type { ProviderAdapterShape } from "../../Services/ProviderAdapter.ts";
import { unavailableActiveTurnInspection } from "../../providerActiveTurnInspection.ts";
import { makeProviderAdapterEventQueue } from "../../providerEventQueueBounds.ts";
import { PROVIDER_SUBAGENT_CAPABILITIES } from "../../providerSubagents.capabilities.ts";
import { remoteSessionTarget } from "./Adapter.session.ts";
import { openSession, type Session } from "./Adapter.lifecycle.ts";
import { makeOhMyPiBackgroundReview } from "./Background.ts";
import { getOhMyPiVersion } from "./Cli.ts";
import { requireSupportedOhMyPiVersion } from "./Provider.version.ts";
import type { spawnOhMyPi } from "./RpcProcess.ts";

const provider = "ohMyPi";
export interface OhMyPiAdapterShape extends ProviderAdapterShape<ProviderAdapterError> {
  readonly provider: "ohMyPi";
}
export class OhMyPiAdapter extends Context.Service<OhMyPiAdapter, OhMyPiAdapterShape>()(
  "@bigbud/server/provider/Layers/OhMyPi/Adapter/OhMyPiAdapter",
) {}

function failure(method: string, cause: unknown) {
  if (
    Schema.is(ProviderAdapterRequestError)(cause) ||
    Schema.is(ProviderAdapterSessionNotFoundError)(cause)
  )
    return cause;
  return new ProviderAdapterRequestError({
    provider,
    method,
    cause,
    detail: cause instanceof Error ? cause.message : String(cause),
  });
}

export const makeOhMyPiAdapter = Effect.fn("makeOhMyPiAdapter")(function* (
  spawn?: typeof spawnOhMyPi,
) {
  const config = yield* ServerConfig;
  const settings = yield* ServerSettingsService;
  const review = makeOhMyPiBackgroundReview(settings);
  const queue = yield* makeProviderAdapterEventQueue<ProviderRuntimeEvent>();
  const sessions = new Map<ThreadId, Session>();
  const starting = new Map<ThreadId, { controller: AbortController; done: Promise<void> }>();
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  function publish(event: ProviderRuntimeEvent) {
    void run(Queue.offer(queue, event));
  }
  function withSession<A>(
    threadId: ThreadId,
    method: string,
    fn: (session: Session) => A | Promise<A>,
  ) {
    return Effect.tryPromise({
      try: async () => {
        const session = sessions.get(threadId);
        if (!session)
          throw new ProviderAdapterSessionNotFoundError({
            threadId,
            provider,
            failureClass: "session-dead",
          });
        return await fn(session);
      },
      catch: (cause) => failure(method, cause),
    });
  }
  const startSession: OhMyPiAdapterShape["startSession"] = Effect.fn("ohMyPi.startSession")(
    function* (input) {
      const { threadId } = input;
      const { providers } = yield* settings.getSettings.pipe(
        Effect.mapError((cause) => failure("settings", cause)),
      );
      if (!providers.ohMyPi.enabled)
        return yield* new ProviderAdapterValidationError({
          provider,
          operation: "startSession",
          issue: "oh-my-pi is disabled.",
        });
      return yield* Effect.tryPromise({
        try: async (signal) => {
          const previous = sessions.get(threadId);
          if (previous?.closing) await previous.close();
          signal.throwIfAborted();
          if (sessions.has(threadId) || starting.has(threadId))
            throw new Error("oh-my-pi session already active.");
          const controller = new AbortController();
          const { promise: done, resolve: complete } = Promise.withResolvers<void>();
          starting.set(threadId, { controller, done });
          try {
            const combined = AbortSignal.any([signal, controller.signal]);
            if (!spawn && !remoteSessionTarget(input))
              requireSupportedOhMyPiVersion(await getOhMyPiVersion(providers.ohMyPi.binaryPath));
            combined.throwIfAborted();
            const session = await openSession(
              input,
              config,
              providers.ohMyPi.binaryPath,
              combined,
              publish,
              () => sessions.delete(threadId),
              spawn,
            );
            combined.throwIfAborted();
            sessions.set(threadId, session);
            return session.snapshot();
          } finally {
            starting.delete(threadId);
            complete();
          }
        },
        catch: (cause) => failure("startSession", cause),
      });
    },
  );
  const stopSession = (threadId: ThreadId) =>
    Effect.promise(async () => {
      const pending = starting.get(threadId);
      pending?.controller.abort();
      if (pending) await pending.done;
      await sessions.get(threadId)?.close();
    });
  const stopAll = () =>
    Effect.suspend(() =>
      Effect.forEach(new Set([...starting.keys(), ...sessions.keys()]), stopSession, {
        discard: true,
      }),
    );
  yield* Effect.addFinalizer(stopAll);
  return {
    provider,
    capabilities: {
      sessionModelSwitch: "in-session",
      supportsAttachments: true,
      supportsSteer: true,
      sessionRecovery: "resume-restart",
      conversationRewind: "unsupported",
      // A canonical fork starts in a separate directory and replays its copied transcript.
      conversationFork: "resume-copy",
      subagents: PROVIDER_SUBAGENT_CAPABILITIES.ohMyPi,
      turnControl: {
        nativeSteer: true,
        interruptTarget: "current-session",
        activeTurnInspection: "unavailable",
        continuation: true,
      },
    },
    runBackgroundReview: (request) =>
      review(request).pipe(Effect.mapError((cause) => failure("backgroundReview", cause))),
    startSession,
    stopSession,
    stopAll,
    inspectActiveTurn: unavailableActiveTurnInspection(provider),
    listSessions: () => Effect.sync(() => Array.from(sessions.values(), (s) => s.snapshot())),
    hasSession: (id) => Effect.sync(() => sessions.has(id)),
    readThread: (id) => withSession(id, "get_messages_page", (s) => s.read()),
    rollbackThread: () =>
      Effect.fail(
        new ProviderAdapterValidationError({
          provider,
          operation: "rollbackThread",
          issue: "Exact rollback is unavailable for oh-my-pi.",
        }),
      ),
    sendTurn: (input) => withSession(input.threadId, "prompt", (s) => s.send(input)),
    interruptTurn: (id, turn) => withSession(id, "abort", (s) => s.controller.interrupt(turn)),
    steerTurn: (id, message, turn) =>
      withSession(id, "steer", (s) => s.controller.steer(message, turn)),
    stopSubagent: (id, native) => withSession(id, "cancel_subagent", (s) => s.stopWorker(native)),
    stopThreadSubagents: (id, agents) =>
      withSession(id, "cancel_subagent", async (s) => {
        await s.stopThreadWorkers(agents.map((a) => a.nativeId));
      }),
    respondToRequest: (id, request, decision) =>
      withSession(id, "extension_ui_response", (s) => s.dialogs.resolve(request, decision)),
    respondToUserInput: (id, request, answers) =>
      withSession(id, "extension_ui_response", (s) =>
        s.dialogs.resolve(request, undefined, answers),
      ),
    streamEvents: Stream.fromQueue(queue),
  } satisfies OhMyPiAdapterShape;
});

export const OhMyPiAdapterLive = Layer.effect(OhMyPiAdapter, makeOhMyPiAdapter());
