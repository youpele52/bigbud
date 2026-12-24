/**
 * AntigravityAdapterLive — Antigravity CLI (`agy acp`) via ACP, one process per session.
 *
 * Declared capabilities (plan Phase 3, adapter behaviour 9): in-session model switch, no steer,
 * rewind or fork, `inspectActiveTurn` unavailable, subagents per the shared table.
 * `sessionRecovery` is left undeclared, as for Devin (G8 passed). No native event logging in v1
 * (observability gap: the optional seam has no logger).
 *
 * Structure follows `Layers/Devin/Adapter.ts`.
 *
 * @module AntigravityAdapterLive
 */
import { EventId, type ProviderRuntimeEvent, type ThreadId } from "@bigbud/contracts";
import { nextUUIDv4 } from "@bigbud/shared/Uuid";
import {
  DateTime,
  Deferred,
  type Duration,
  Effect,
  FileSystem,
  Layer,
  Path,
  PubSub,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/process";

import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterValidationError,
} from "../../Errors.ts";
import { stopAcpSessions } from "../../acp/AcpAdapterSupport.ts";
import { makeAcpSessionStop } from "../../acp/AcpSessionStop.ts";
import {
  settlePendingApprovalsAsCancelled,
  settlePendingUserInputsAsEmptyAnswers,
} from "../../acp/acpPendingRequests.ts";
import { resolveAntigravityProfileDirectory } from "../../acp/AntigravityAcpSupport.env.ts";
import { prepareAntigravityProfile } from "../../acp/AntigravityAcpSupport.profile.ts";
import { unavailableActiveTurnInspection } from "../../providerActiveTurnInspection.ts";
import { makeProviderAdapterEventPubSub } from "../../providerEventQueueBounds.ts";
import { requireLiveAdapterSession } from "../../providerSessionLookup.ts";
import { PROVIDER_SUBAGENT_CAPABILITIES } from "../../providerSubagents.capabilities.ts";
import {
  AntigravityAdapter,
  type AntigravityAdapterShape,
} from "../../Services/Antigravity/Adapter.ts";
import { AntigravityProvider } from "../../Services/Antigravity/Provider.ts";
import { PROVIDER, type AntigravitySessionContext } from "./Adapter.helpers.ts";
import { interruptAntigravityTurn } from "./Adapter.interrupt.ts";
import { stopAcpThreadSubagents } from "../../acp/AcpSubagents.adapter.ts";
import { deleteAntigravityNativeSession } from "./Adapter.nativeSession.ts";
import { makeAntigravitySendTurnEffect } from "./Adapter.sendTurn.ts";
import { makeAntigravityStartSessionEffect } from "./Adapter.startSession.ts";

export interface AntigravityAdapterLiveOptions {
  /** Defaults to `ANTIGRAVITY_INTERRUPT_SETTLE_TIMEOUT` (10 s). */
  readonly interruptSettleTimeout?: Duration.Input;
}

export const makeAntigravityAdapter = (options?: AntigravityAdapterLiveOptions) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const adapterScope = yield* Scope.Scope;
    const serverConfig = yield* ServerConfig;
    const serverSettingsService = yield* ServerSettingsService;
    const provider = yield* AntigravityProvider;
    const profileDirectory = resolveAntigravityProfileDirectory(serverConfig.stateDir);

    const sessions = new Map<ThreadId, AntigravitySessionContext>();
    const threadLocks = new Map<string, Semaphore.Semaphore>();
    const runtimeEventPubSub = yield* makeProviderAdapterEventPubSub<ProviderRuntimeEvent>();
    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const makeEventStamp = () =>
      Effect.all({ eventId: Effect.map(nextUUIDv4, (id) => EventId.make(id)), createdAt: nowIso });
    const offerRuntimeEvent = (event: ProviderRuntimeEvent) =>
      PubSub.publish(runtimeEventPubSub, event).pipe(Effect.asVoid);

    const withThreadLock = <A, E, R>(threadId: string, effect: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        let semaphore = threadLocks.get(threadId);
        if (!semaphore) {
          semaphore = Semaphore.makeUnsafe(1);
          threadLocks.set(threadId, semaphore);
        }
        return semaphore.withPermit(effect);
      });

    const requireSession = (threadId: ThreadId) =>
      requireLiveAdapterSession({
        provider: PROVIDER,
        threadId,
        session: sessions.get(threadId),
        isLive: (ctx) => !ctx.stopped,
      });

    const stopSessionInternal = makeAcpSessionStop<AntigravitySessionContext>({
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

    const processError = (threadId: ThreadId, detail: string, cause: unknown) =>
      new ProviderAdapterProcessError({ provider: PROVIDER, threadId, detail, cause });

    const startSession: AntigravityAdapterShape["startSession"] = (input) =>
      withThreadLock(
        input.threadId,
        makeAntigravityStartSessionEffect(
          {
            childProcessSpawner,
            serverConfig: {
              stateDir: serverConfig.stateDir,
              host: serverConfig.host,
              port: serverConfig.port,
            },
            profileDirectory,
            sessions,
            notificationScope: adapterScope,
            stopSessionInternal,
            getSettings: (threadId) =>
              serverSettingsService.getSettings.pipe(
                Effect.map((settings) => settings.providers.antigravity),
                Effect.mapError((error) => processError(threadId, error.message, error)),
              ),
            prepareProfile: (threadId) =>
              prepareAntigravityProfile({ profileDirectory }).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
                Effect.mapError((error) => processError(threadId, error.message, error)),
              ),
            provider,
            makeEventStamp,
            offerRuntimeEvent,
            nowIso,
          },
          input,
        ).pipe(Effect.scoped),
      );

    const sendTurn: AntigravityAdapterShape["sendTurn"] = (input) =>
      makeAntigravitySendTurnEffect(
        {
          fileSystem,
          attachmentsDir: serverConfig.attachmentsDir,
          nowIso,
          makeEventStamp,
          offerRuntimeEvent,
          requireSession,
          turnScope: adapterScope,
          provider,
        },
        input,
      );

    const providerTurnDeps = { provider: PROVIDER, nowIso, makeEventStamp, offerRuntimeEvent };

    const interruptTurn: AntigravityAdapterShape["interruptTurn"] = (threadId) =>
      Effect.flatMap(requireSession(threadId), (ctx) =>
        interruptAntigravityTurn({
          ctx,
          providerTurnDeps,
          // The watchdog fires after this call returned: take the thread lock like `stopSession`,
          // so it cannot interleave with a `startSession` replacing this session.
          stopSessionInternal: (session) =>
            withThreadLock(session.threadId, stopSessionInternal(session)),
          scope: adapterScope,
          ...(options?.interruptSettleTimeout !== undefined
            ? { settleTimeout: options.interruptSettleTimeout }
            : {}),
        }),
      );

    const stopThreadSubagents: AntigravityAdapterShape["stopThreadSubagents"] = (
      threadId,
      subagents,
    ) =>
      Effect.flatMap(requireSession(threadId), (ctx) =>
        stopAcpThreadSubagents(providerTurnDeps, ctx, subagents),
      );

    const respondToRequest: AntigravityAdapterShape["respondToRequest"] = (
      threadId,
      requestId,
      decision,
    ) =>
      Effect.gen(function* () {
        const pending = (yield* requireSession(threadId)).pendingApprovals.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/request_permission",
            detail: `Unknown pending approval request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.decision, decision);
      });

    const respondToUserInput: AntigravityAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      answers,
    ) =>
      Effect.gen(function* () {
        const pending = (yield* requireSession(threadId)).pendingUserInputs.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "user-input/respond",
            detail: `Unknown pending user-input request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.answers, answers);
      });

    const readThread: AntigravityAdapterShape["readThread"] = (threadId) =>
      Effect.map(requireSession(threadId), (ctx) => ({ threadId, turns: ctx.turns }));

    const rollbackThread: AntigravityAdapterShape["rollbackThread"] = (threadId) =>
      Effect.flatMap(requireSession(threadId), () =>
        Effect.fail(
          new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "rollbackThread",
            issue: "Antigravity does not support rewinding a session.",
          }),
        ),
      );

    const stopSession: AntigravityAdapterShape["stopSession"] = (threadId) =>
      withThreadLock(threadId, Effect.flatMap(requireSession(threadId), stopSessionInternal));

    const listSessions: AntigravityAdapterShape["listSessions"] = () =>
      Effect.sync(() =>
        Array.from(sessions.values(), (ctx) => {
          const { activeTurnId: _activeTurnId, ...session } = ctx.session;
          return {
            ...session,
            status: ctx.activeTurnId ? ("running" as const) : ("ready" as const),
            ...(ctx.activeTurnId ? { activeTurnId: ctx.activeTurnId } : {}),
          };
        }),
      );

    const hasSession: AntigravityAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => {
        const ctx = sessions.get(threadId);
        return ctx !== undefined && !ctx.stopped;
      });

    const stopAll: AntigravityAdapterShape["stopAll"] = () =>
      stopAcpSessions(sessions.values(), stopSessionInternal);

    yield* Effect.addFinalizer(() =>
      stopAcpSessions(sessions.values(), stopSessionInternal).pipe(
        Effect.tap(() => PubSub.shutdown(runtimeEventPubSub)),
      ),
    );

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
        subagents: PROVIDER_SUBAGENT_CAPABILITIES.antigravity,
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
      deleteNativeSession: (input) =>
        deleteAntigravityNativeSession({ profileDirectory, sessions, ...input }),
      listSessions,
      hasSession,
      stopAll,
      streamEvents: Stream.fromPubSub(runtimeEventPubSub),
    } satisfies AntigravityAdapterShape;
  });

export const AntigravityAdapterLive = Layer.effect(AntigravityAdapter, makeAntigravityAdapter());

export function makeAntigravityAdapterLive(options?: AntigravityAdapterLiveOptions) {
  return Layer.effect(AntigravityAdapter, makeAntigravityAdapter(options));
}
