import { makeAcpModeSetter } from "../../acp/acpLiveModes.ts";
/**
 * DevinAdapterLive — Devin CLI (`devin acp`) via ACP.
 *
 * @module DevinAdapterLive
 */
import { EventId } from "@bigbud/contracts";
import {
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  PubSub,
  Scope,
  Semaphore,
  Stream,
  SynchronizedRef,
} from "effect";
import { ChildProcessSpawner } from "effect/process";

import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../../Errors.ts";
import { stopAcpSessions } from "../../acp/AcpAdapterSupport.ts";
import { makeAcpSessionStop } from "../../acp/AcpSessionStop.ts";
import { interruptAcpTurn } from "../../acp/AcpTurnInterrupt.ts";
import { closeAcpProviderTurn } from "../../acp/AcpProviderTurns.ts";
import {
  reportUnconfirmedAcpSubagents,
  stopAcpThreadSubagents,
} from "../../acp/AcpSubagents.adapter.ts";
import { requireLiveAdapterSession } from "../../providerSessionLookup.ts";
import { DevinAdapter, type DevinAdapterShape } from "../../Services/Devin/Adapter.ts";
import { unavailableActiveTurnInspection } from "../../providerActiveTurnInspection.ts";
import { makeEventNdjsonLogger } from "../EventNdjsonLogger.ts";
import {
  PROVIDER,
  type DevinAdapterLiveOptions,
  type DevinSessionContext,
  Deferred,
  settlePendingApprovalsAsCancelled,
  settlePendingUserInputsAsEmptyAnswers,
} from "./Adapter.helpers.ts";
import { makeSendTurnEffect } from "./Adapter.sendTurn.ts";
import { makeStartSessionEffect } from "./Adapter.startSession.ts";

import type { ProviderRuntimeEvent, ThreadId } from "@bigbud/contracts";

import { PROVIDER_SUBAGENT_CAPABILITIES } from "../../providerSubagents.capabilities.ts";
import { makeProviderAdapterEventPubSub } from "../../providerEventQueueBounds.ts";
import { nextUUIDv4 } from "@bigbud/shared/Uuid";
function makeDevinAdapter(options?: DevinAdapterLiveOptions) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const adapterScope = yield* Scope.Scope;
    const serverConfig = yield* Effect.service(ServerConfig);
    const serverSettingsService = yield* ServerSettingsService;
    const nativeEventLogger =
      options?.nativeEventLogger ??
      (options?.nativeEventLogPath !== undefined
        ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, {
            stream: "native",
          })
        : undefined);
    const managedNativeEventLogger =
      options?.nativeEventLogger === undefined ? nativeEventLogger : undefined;

    const sessions = new Map<ThreadId, DevinSessionContext>();
    const threadLocksRef = yield* SynchronizedRef.make(new Map<string, Semaphore.Semaphore>());
    const runtimeEventPubSub = yield* makeProviderAdapterEventPubSub<ProviderRuntimeEvent>();

    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const nextEventId = Effect.map(nextUUIDv4, (id) => EventId.make(id));
    const makeEventStamp = () => Effect.all({ eventId: nextEventId, createdAt: nowIso });

    const offerRuntimeEvent = (event: ProviderRuntimeEvent) =>
      PubSub.publish(runtimeEventPubSub, event).pipe(Effect.asVoid);

    const getThreadSemaphore = (threadId: string) =>
      SynchronizedRef.modifyEffect(threadLocksRef, (current) => {
        const existing = Option.fromNullishOr(current.get(threadId));
        return Option.match(existing, {
          onNone: () =>
            Semaphore.make(1).pipe(
              Effect.map((semaphore) => {
                const next = new Map(current);
                next.set(threadId, semaphore);
                return [semaphore, next] as const;
              }),
            ),
          onSome: (semaphore) => Effect.succeed([semaphore, current] as const),
        });
      });

    const withThreadLock = <A, E, R>(threadId: string, effect: Effect.Effect<A, E, R>) =>
      Effect.flatMap(getThreadSemaphore(threadId), (semaphore) => semaphore.withPermit(effect));

    const requireSession = (
      threadId: ThreadId,
    ): Effect.Effect<DevinSessionContext, ProviderAdapterSessionNotFoundError> => {
      return requireLiveAdapterSession({
        provider: PROVIDER,
        threadId,
        session: sessions.get(threadId),
        isLive: (ctx) => !ctx.stopped,
      });
    };

    const stopSessionInternal = makeAcpSessionStop<DevinSessionContext>({
      provider: PROVIDER,
      sessions,
      settlePending: (ctx) =>
        Effect.all([
          settlePendingApprovalsAsCancelled(ctx.pendingApprovals),
          settlePendingUserInputsAsEmptyAnswers(ctx.pendingUserInputs),
        ]).pipe(Effect.asVoid),
      offerRuntimeEvent,
      makeEventStamp,
    });

    const getDevinSettings = (threadId: ThreadId) =>
      serverSettingsService.getSettings.pipe(
        Effect.map((settings) => settings.providers.devin),
        Effect.mapError(
          (error) =>
            new ProviderAdapterProcessError({
              provider: PROVIDER,
              threadId,
              detail: error.message,
              cause: error,
            }),
        ),
      );

    const startSession: DevinAdapterShape["startSession"] = (input) =>
      withThreadLock(
        input.threadId,
        makeStartSessionEffect(
          {
            childProcessSpawner,
            nativeEventLogger,
            remoteAgentPtyResolver: options?.remoteAgentPtyResolver,
            sessionFsOwner: options?.sessionFsOwner,
            remoteWorkspaceReadinessProbe: options?.remoteWorkspaceReadinessProbe,
            serverConfig: {
              stateDir: serverConfig.stateDir,
              host: serverConfig.host,
              port: serverConfig.port,
            },
            sessions,
            notificationScope: adapterScope,
            stopSessionInternal,
            getDevinSettings,
            makeEventStamp,
            offerRuntimeEvent,
            nowIso,
          },
          input,
        ).pipe(Effect.scoped),
      );

    const sendTurn: DevinAdapterShape["sendTurn"] = (input) =>
      makeSendTurnEffect(
        {
          fileSystem,
          attachmentsDir: serverConfig.attachmentsDir,
          nowIso,
          makeEventStamp,
          offerRuntimeEvent,
          requireSession,
          turnScope: adapterScope,
        },
        input,
      );

    const providerTurnDeps = { provider: PROVIDER, nowIso, makeEventStamp, offerRuntimeEvent };

    // No settle watchdog: stopping an agent that ignores cancel is only qualified for Antigravity.
    // Live cancellable subagents are cancelled before the root; a turn Devin started on its own
    // ends as cancelled.
    const interruptTurn: DevinAdapterShape["interruptTurn"] = (threadId) =>
      Effect.flatMap(requireSession(threadId), (ctx) =>
        interruptAcpTurn({
          provider: PROVIDER,
          ctx,
          settlePending: (session) =>
            settlePendingApprovalsAsCancelled(session.pendingApprovals).pipe(
              Effect.andThen(settlePendingUserInputsAsEmptyAnswers(session.pendingUserInputs)),
            ),
          onUnconfirmedSubagents: (unconfirmed) =>
            reportUnconfirmedAcpSubagents(providerTurnDeps, ctx, unconfirmed),
        }).pipe(Effect.andThen(closeAcpProviderTurn(providerTurnDeps, ctx, "cancelled"))),
      );

    const stopThreadSubagents: DevinAdapterShape["stopThreadSubagents"] = (threadId, subagents) =>
      Effect.flatMap(requireSession(threadId), (ctx) =>
        stopAcpThreadSubagents(providerTurnDeps, ctx, subagents),
      );

    const respondToRequest: DevinAdapterShape["respondToRequest"] = (
      threadId,
      requestId,
      decision,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingApprovals.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/request_permission",
            detail: `Unknown pending approval request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.decision, decision);
      });

    const respondToUserInput: DevinAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      answers,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingUserInputs.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "user-input/respond",
            detail: `Unknown pending user-input request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.answers, answers);
      });

    const readThread: DevinAdapterShape["readThread"] = (threadId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        return { threadId, turns: ctx.turns };
      });

    const rollbackThread: DevinAdapterShape["rollbackThread"] = (threadId, numTurns) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        if (!Number.isInteger(numTurns) || numTurns < 1) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "rollbackThread",
            issue: "numTurns must be an integer >= 1.",
          });
        }
        const nextLength = Math.max(0, ctx.turns.length - numTurns);
        ctx.turns.splice(nextLength);
        return { threadId, turns: ctx.turns };
      });

    const stopSession: DevinAdapterShape["stopSession"] = (threadId) =>
      withThreadLock(
        threadId,
        Effect.gen(function* () {
          const ctx = yield* requireSession(threadId);
          yield* stopSessionInternal(ctx);
        }),
      );

    const listSessions: DevinAdapterShape["listSessions"] = () =>
      Effect.sync(() =>
        Array.from(sessions.values(), (c) => {
          const { activeTurnId: _activeTurnId, ...session } = c.session;
          return {
            ...session,
            status: c.activeTurnId ? ("running" as const) : ("ready" as const),
            ...(c.activeTurnId ? { activeTurnId: c.activeTurnId } : {}),
          };
        }),
      );

    const hasSession: DevinAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => {
        const c = sessions.get(threadId);
        return c !== undefined && !c.stopped;
      });

    const stopAll: DevinAdapterShape["stopAll"] = () =>
      stopAcpSessions(sessions.values(), stopSessionInternal);

    yield* Effect.addFinalizer(() =>
      stopAcpSessions(sessions.values(), stopSessionInternal).pipe(
        Effect.tap(() => PubSub.shutdown(runtimeEventPubSub)),
        Effect.tap(() => managedNativeEventLogger?.close() ?? Effect.void),
      ),
    );

    const streamEvents = Stream.fromPubSub(runtimeEventPubSub);

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
        subagents: PROVIDER_SUBAGENT_CAPABILITIES.devin,
      },
      startSession,
      sendTurn,
      interruptTurn,
      stopThreadSubagents,
      inspectActiveTurn: unavailableActiveTurnInspection(PROVIDER),
      readThread,
      rollbackThread,
      respondToRequest,
      respondToUserInput,
      stopSession,
      setProviderModes: makeAcpModeSetter((id) => sessions.get(id)),
      listSessions,
      hasSession,
      stopAll,
      streamEvents,
    } satisfies DevinAdapterShape;
  });
}

export const DevinAdapterLive = Layer.effect(DevinAdapter, makeDevinAdapter());

export function makeDevinAdapterLive(opts?: DevinAdapterLiveOptions) {
  return Layer.effect(DevinAdapter, makeDevinAdapter(opts));
}
