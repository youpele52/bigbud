import { makeAcpModeSetter } from "../../acp/acpLiveModes.ts";
/**
 * CursorAdapterLive — Cursor CLI (`agent acp`) via ACP.
 *
 * @module CursorAdapterLive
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
import { CursorAdapter, type CursorAdapterShape } from "../../Services/Cursor/Adapter.ts";
import { unavailableActiveTurnInspection } from "../../providerActiveTurnInspection.ts";
import { makeEventNdjsonLogger } from "../EventNdjsonLogger.ts";
import {
  PROVIDER,
  type CursorAdapterLiveOptions,
  type CursorSessionContext,
  Deferred,
  settlePendingApprovalsAsCancelled,
  settlePendingUserInputsAsCancelled,
} from "./Adapter.helpers.ts";
import { makeSendTurnEffect } from "./Adapter.sendTurn.ts";
import { makeStartSessionEffect } from "./Adapter.startSession.ts";

import type { ProviderRuntimeEvent, ThreadId } from "@bigbud/contracts";

import { PROVIDER_SUBAGENT_CAPABILITIES } from "../../providerSubagents.capabilities.ts";
import { makeProviderAdapterEventPubSub } from "../../providerEventQueueBounds.ts";
import { nextUUIDv4 } from "@bigbud/shared/Uuid";
function makeCursorAdapter(options?: CursorAdapterLiveOptions) {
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

    const sessions = new Map<ThreadId, CursorSessionContext>();
    const threadLocksRef = yield* SynchronizedRef.make(new Map<string, Semaphore.Semaphore>());
    const runtimeEventPubSub = yield* makeProviderAdapterEventPubSub<ProviderRuntimeEvent>();

    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const nextEventId = Effect.map(nextUUIDv4, (id) => EventId.make(id));
    const makeEventStamp = () => Effect.all({ eventId: nextEventId, createdAt: nowIso });

    const offerRuntimeEvent = (event: ProviderRuntimeEvent) =>
      PubSub.publish(runtimeEventPubSub, event).pipe(Effect.asVoid);

    const getThreadSemaphore = (threadId: string) =>
      SynchronizedRef.modifyEffect(threadLocksRef, (current) => {
        const existing: Option.Option<Semaphore.Semaphore> = Option.fromNullishOr(
          current.get(threadId),
        );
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
    ): Effect.Effect<CursorSessionContext, ProviderAdapterSessionNotFoundError> => {
      return requireLiveAdapterSession({
        provider: PROVIDER,
        threadId,
        session: sessions.get(threadId),
        isLive: (ctx) => !ctx.stopped,
      });
    };

    const stopSessionInternal = makeAcpSessionStop<CursorSessionContext>({
      provider: PROVIDER,
      sessions,
      settlePending: (ctx) =>
        Effect.all([
          settlePendingApprovalsAsCancelled(ctx.pendingApprovals),
          settlePendingUserInputsAsCancelled(ctx.pendingUserInputs),
        ]).pipe(Effect.asVoid),
      offerRuntimeEvent,
      makeEventStamp,
    });

    const getCursorSettings = (threadId: ThreadId) =>
      serverSettingsService.getSettings.pipe(
        Effect.map((settings) => settings.providers.cursor),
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

    const startSession: CursorAdapterShape["startSession"] = (input) =>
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
            getCursorSettings,
            makeEventStamp,
            offerRuntimeEvent,
            nowIso,
          },
          input,
        ).pipe(Effect.scoped),
      );

    const sendTurn: CursorAdapterShape["sendTurn"] = (input) =>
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
    const interruptTurn: CursorAdapterShape["interruptTurn"] = (threadId) =>
      Effect.flatMap(requireSession(threadId), (ctx) =>
        interruptAcpTurn({
          provider: PROVIDER,
          ctx,
          settlePending: (session) =>
            settlePendingApprovalsAsCancelled(session.pendingApprovals).pipe(
              Effect.andThen(settlePendingUserInputsAsCancelled(session.pendingUserInputs)),
            ),
          onUnconfirmedSubagents: (unconfirmed) =>
            reportUnconfirmedAcpSubagents(providerTurnDeps, ctx, unconfirmed),
        }).pipe(Effect.andThen(closeAcpProviderTurn(providerTurnDeps, ctx, "cancelled"))),
      );

    const stopThreadSubagents: CursorAdapterShape["stopThreadSubagents"] = (threadId, subagents) =>
      Effect.flatMap(requireSession(threadId), (ctx) =>
        stopAcpThreadSubagents(providerTurnDeps, ctx, subagents),
      );

    const stopSubagent: CursorAdapterShape["stopSubagent"] = (threadId, nativeTaskId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const result = yield* (
          ctx.acp.subagents?.cancelLive([nativeTaskId]) ??
            Effect.succeed({ cancelled: [], unconfirmed: [] })
        );
        if (result.cancelled.length === 0) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "_x.ai/subagent/cancel",
            detail:
              result.unconfirmed.length > 0
                ? "Grok did not confirm that the subagent stopped."
                : `No running subagent: ${nativeTaskId}`,
          });
        }
      });

    const respondToRequest: CursorAdapterShape["respondToRequest"] = (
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

    const respondToUserInput: CursorAdapterShape["respondToUserInput"] = (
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
            method: "cursor/ask_question",
            detail: `Unknown pending user-input request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.resolution, { outcome: "answered", answers });
      });

    const readThread: CursorAdapterShape["readThread"] = (threadId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        return { threadId, turns: ctx.turns };
      });

    const rollbackThread: CursorAdapterShape["rollbackThread"] = (threadId, numTurns) =>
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

    const stopSession: CursorAdapterShape["stopSession"] = (threadId) =>
      withThreadLock(
        threadId,
        Effect.gen(function* () {
          const ctx = yield* requireSession(threadId);
          yield* stopSessionInternal(ctx);
        }),
      );

    const listSessions: CursorAdapterShape["listSessions"] = () =>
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

    const hasSession: CursorAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => {
        const c = sessions.get(threadId);
        return c !== undefined && !c.stopped;
      });

    const stopAll: CursorAdapterShape["stopAll"] = () =>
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
        subagents: PROVIDER_SUBAGENT_CAPABILITIES.cursor,
      },
      startSession,
      sendTurn,
      interruptTurn,
      stopSubagent,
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
    } satisfies CursorAdapterShape;
  });
}

export const CursorAdapterLive = Layer.effect(CursorAdapter, makeCursorAdapter());

export function makeCursorAdapterLive(opts?: CursorAdapterLiveOptions) {
  return Layer.effect(CursorAdapter, makeCursorAdapter(opts));
}
