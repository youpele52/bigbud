import { acpAutoApproval } from "../../acp/acpLiveModes.ts";
import { type ProviderRuntimeEvent, type ThreadId } from "@bigbud/contracts";
import { FULL_ACCESS_AUTO_APPROVE_AFTER_MS } from "@bigbud/shared/approvals";
import { Effect, Exit, Scope } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { initialAcpTurnState } from "../../acp/AcpTurnSettlement.ts";
import { type CursorAdapterShape } from "../../Services/Cursor/Adapter.ts";
import type { RemoteAgentPtyResolver } from "../../../remote-agent/remoteAgentPtyAdapter.ts";
import { prepareAcpThreadOrchestrationBridge } from "../../../orchestration-tools/orchestrationMcpBridge.session.ts";
import { prepareAcpRemoteWorkspaceSession } from "../AcpRemoteWorkspace.session.ts";
import {
  type CursorAdapterLiveOptions,
  type CursorEventStamp,
  type CursorSessionContext,
  type PendingApproval,
  type PendingUserInput,
  ApprovalRequestId,
  RuntimeRequestId,
  Deferred,
  ProviderAdapterValidationError,
  ProviderAdapterProcessError,
  acpPermissionOutcome,
  mapAcpToAdapterError,
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
  parsePermissionRequest,
  makeAcpNativeLoggers,
  makeCursorAcpRuntime,
  CURSOR_RESUME_VERSION,
  PROVIDER,
  applyRequestedSessionConfiguration,
  parseCursorResume,
  scheduleFullAccessPermissionAutoApproval,
  selectAutoApprovedPermissionOption,
} from "./Adapter.helpers.ts";
import { cursorBinaryPath } from "../../acp/CursorAcpSupport.ts";
import { mapCursorStartError } from "./Adapter.startSession.errors.ts";
import { resolveCursorHost } from "./Provider.host.ts";
import { forkNotificationFiber, logNative } from "./Adapter.startSession.events.ts";
import { registerCursorExtensionHandlers } from "./Adapter.startSession.extensions.ts";

interface StartSessionDeps {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly nativeEventLogger: CursorAdapterLiveOptions["nativeEventLogger"] | undefined;
  readonly remoteAgentPtyResolver: RemoteAgentPtyResolver | undefined;
  readonly sessionFsOwner?: CursorAdapterLiveOptions["sessionFsOwner"];
  readonly remoteWorkspaceReadinessProbe: CursorAdapterLiveOptions["remoteWorkspaceReadinessProbe"];
  readonly serverConfig: {
    readonly stateDir: string;
    readonly host: string | undefined;
    readonly port: number;
  };
  readonly sessions: Map<ThreadId, CursorSessionContext>;
  readonly notificationScope: Scope.Scope;
  readonly stopSessionInternal: (ctx: CursorSessionContext) => Effect.Effect<void>;
  readonly getCursorSettings: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Parameters<typeof makeCursorAcpRuntime>[0]["cursorSettings"],
    ProviderAdapterProcessError
  >;
  readonly makeEventStamp: () => Effect.Effect<CursorEventStamp>;
  readonly offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.Effect<void>;
  readonly nowIso: Effect.Effect<string>;
}

export function makeStartSessionEffect(
  deps: StartSessionDeps,
  input: Parameters<CursorAdapterShape["startSession"]>[0],
) {
  return Effect.gen(function* () {
    if (input.provider !== undefined && input.provider !== PROVIDER) {
      return yield* new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "startSession",
        issue: `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
      });
    }
    if (!input.cwd?.trim()) {
      return yield* new ProviderAdapterValidationError({
        provider: PROVIDER,
        operation: "startSession",
        issue: "cwd is required and must be non-empty.",
      });
    }

    const sessionEpoch = input.sessionEpoch ?? 0;
    const cursorModelSelection =
      input.modelSelection?.provider === "cursor" ? input.modelSelection : undefined;
    const existing = deps.sessions.get(input.threadId);
    if (existing && !existing.stopped) {
      yield* deps.stopSessionInternal(existing);
    }

    const pendingApprovals = new Map<ApprovalRequestId, PendingApproval>();
    const pendingUserInputs = new Map<ApprovalRequestId, PendingUserInput>();
    const sessionScope = yield* Scope.make("sequential");
    let sessionScopeTransferred = false;
    yield* Effect.addFinalizer(() =>
      sessionScopeTransferred ? Effect.void : Scope.close(sessionScope, Exit.void),
    );
    let ctx!: CursorSessionContext;

    const acpNativeLoggers = makeAcpNativeLoggers({
      nativeEventLogger: deps.nativeEventLogger,
      provider: PROVIDER,
      threadId: input.threadId,
    });
    const cursorSettings = yield* deps.getCursorSettings(input.threadId);
    const resumeSessionId = parseCursorResume(input.resumeCursor)?.sessionId;
    const orchestration = yield* Effect.tryPromise({
      try: () =>
        prepareAcpThreadOrchestrationBridge({
          stateDir: deps.serverConfig.stateDir,
          threadId: input.threadId,
          host: deps.serverConfig.host,
          port: deps.serverConfig.port,
        }),
      catch: (cause) =>
        new ProviderAdapterProcessError({
          provider: PROVIDER,
          threadId: input.threadId,
          detail: "Failed to prepare Grok Build thread orchestration bridge.",
          cause,
        }),
    });
    const workspaceSession = yield* prepareAcpRemoteWorkspaceSession({
      provider: PROVIDER,
      sessionInput: input,
      ptyResolver: deps.remoteAgentPtyResolver,
      orchestrationCleanup: orchestration.bridge.cleanup,
      ...(deps.sessionFsOwner ? { sessionFsOwner: deps.sessionFsOwner } : {}),
      ...(deps.remoteWorkspaceReadinessProbe
        ? { readinessProbe: deps.remoteWorkspaceReadinessProbe }
        : {}),
    });
    // Never fails, but an interrupted start must still release the workspace session.
    const host = yield* resolveCursorHost(
      cursorBinaryPath(cursorSettings),
      deps.childProcessSpawner,
    ).pipe(Effect.onError(() => Effect.promise(workspaceSession.cleanup)));
    const acp = yield* makeCursorAcpRuntime({
      host,
      cursorSettings,
      childProcessSpawner: deps.childProcessSpawner,
      cwd: workspaceSession.sessionCwd,
      spawnCwd: workspaceSession.processCwd,
      ...(workspaceSession.remoteBridge
        ? { clientCapabilities: workspaceSession.remoteBridge.clientCapabilities }
        : {}),
      ...(resumeSessionId ? { resumeSessionId } : {}),
      mcpServers: orchestration.mcpServers,
      clientInfo: { name: "bigbud", version: "0.0.0" },
      ...acpNativeLoggers,
    }).pipe(
      Effect.provideService(Scope.Scope, sessionScope),
      Effect.mapError(
        (cause) =>
          new ProviderAdapterProcessError({
            provider: PROVIDER,
            threadId: input.threadId,
            detail: cause.message,
            cause,
          }),
      ),
      Effect.onError(() => Effect.promise(workspaceSession.cleanup)),
    );

    const started = yield* Effect.gen(function* () {
      if (workspaceSession.remoteBridge) {
        yield* workspaceSession.remoteBridge.registerHandlers(acp);
      }
      yield* registerCursorExtensionHandlers({
        acp,
        nativeEventLogger: deps.nativeEventLogger,
        pendingUserInputs,
        sessionEpoch,
        threadId: input.threadId,
        getSessionContext: () => ctx,
        makeEventStamp: deps.makeEventStamp,
        offerRuntimeEvent: deps.offerRuntimeEvent,
      });
      yield* acp.handleRequestPermission((params) =>
        Effect.gen(function* () {
          yield* logNative(deps, input.threadId, "session/request_permission", params);
          if (ctx?.autoApprove ?? acpAutoApproval(input)) {
            const autoApprovedOptionId = selectAutoApprovedPermissionOption(params);
            if (autoApprovedOptionId !== undefined) {
              return {
                outcome: {
                  outcome: "selected" as const,
                  optionId: autoApprovedOptionId,
                },
              };
            }
          }
          const permissionRequest = parsePermissionRequest(params);
          const requestId = ApprovalRequestId.make(crypto.randomUUID());
          const runtimeRequestId = RuntimeRequestId.make(requestId);
          const decision =
            yield* Deferred.make<import("@bigbud/contracts").ProviderApprovalDecision>();
          pendingApprovals.set(requestId, { decision, kind: permissionRequest.kind });
          const autoApproveAfterMs =
            (ctx?.autoApprove ?? acpAutoApproval(input))
              ? FULL_ACCESS_AUTO_APPROVE_AFTER_MS
              : undefined;
          yield* deps.offerRuntimeEvent(
            makeAcpRequestOpenedEvent({
              stamp: yield* deps.makeEventStamp(),
              session: { sessionEpoch },
              provider: PROVIDER,
              threadId: input.threadId,
              turnId: ctx?.activeTurnId,
              requestId: runtimeRequestId,
              permissionRequest,
              detail: permissionRequest.detail ?? JSON.stringify(params).slice(0, 2000),
              args: params,
              source: "acp.jsonrpc",
              method: "session/request_permission",
              rawPayload: params,
              ...(autoApproveAfterMs !== undefined ? { autoApproveAfterMs } : {}),
            }),
          );
          if (autoApproveAfterMs !== undefined) {
            scheduleFullAccessPermissionAutoApproval({
              requestId,
              pendingApprovals,
              stopped: () => ctx?.stopped ?? false,
              decision,
            });
          }
          const resolved = yield* Deferred.await(decision);
          pendingApprovals.delete(requestId);
          yield* deps.offerRuntimeEvent(
            makeAcpRequestResolvedEvent({
              stamp: yield* deps.makeEventStamp(),
              session: { sessionEpoch },
              provider: PROVIDER,
              threadId: input.threadId,
              turnId: ctx?.activeTurnId,
              requestId: runtimeRequestId,
              permissionRequest,
              decision: resolved,
            }),
          );
          return {
            outcome:
              resolved === "cancel"
                ? ({ outcome: "cancelled" } as const)
                : {
                    outcome: "selected" as const,
                    optionId: acpPermissionOutcome(resolved),
                  },
          };
        }),
      );
      const session = yield* acp.start();
      workspaceSession.remoteBridge?.bindCaller?.(session.sessionId);
      return session;
    }).pipe(
      Effect.mapError((error) =>
        mapCursorStartError(input.threadId, error, {
          host,
          resuming: resumeSessionId !== undefined,
        }),
      ),
      Effect.onError(() => Effect.promise(workspaceSession.cleanup)),
    );

    yield* applyRequestedSessionConfiguration({
      runtime: acp,
      runtimeMode: input.runtimeMode,
      interactionMode: undefined,
      providerModeSelection: input.providerModeSelection,
      host,
      modelSelection: cursorModelSelection,
      mapError: ({ cause, method }) =>
        mapAcpToAdapterError(PROVIDER, input.threadId, method, cause),
    }).pipe(Effect.onError(() => Effect.promise(workspaceSession.cleanup)));

    const now = yield* deps.nowIso;
    const session = {
      provider: PROVIDER,
      status: "ready",
      runtimeMode: input.runtimeMode,
      cwd: workspaceSession.sessionCwd,
      providerRuntimeExecutionTargetId:
        workspaceSession.executionContext.executionTargets.providerRuntimeExecutionTargetId,
      workspaceExecutionTargetId:
        workspaceSession.executionContext.executionTargets.workspaceExecutionTargetId,
      model: cursorModelSelection?.model,
      threadId: input.threadId,
      sessionEpoch,
      resumeCursor: {
        schemaVersion: CURSOR_RESUME_VERSION,
        sessionId: started.sessionId,
      },
      createdAt: now,
      updatedAt: now,
    } satisfies import("@bigbud/contracts").ProviderSession;

    ctx = {
      autoApprove: acpAutoApproval(input),
      threadId: input.threadId,
      sessionEpoch,
      session,
      scope: sessionScope,
      acp,
      host,
      orchestrationBridgeCleanup: workspaceSession.cleanup,
      notificationFiber: undefined,
      pendingApprovals,
      pendingUserInputs,
      turns: [],
      lastPlanFingerprint: undefined,
      activeTurnId: undefined,
      ...initialAcpTurnState(),
      stopped: false,
    };

    ctx.notificationFiber = yield* forkNotificationFiber(deps, ctx, deps.notificationScope);
    deps.sessions.set(input.threadId, ctx);
    sessionScopeTransferred = true;

    yield* deps.offerRuntimeEvent({
      type: "session.started",
      ...(yield* deps.makeEventStamp()),
      sessionEpoch,
      provider: PROVIDER,
      threadId: input.threadId,
      payload: { resume: started.initializeResult },
    });
    yield* deps.offerRuntimeEvent({
      type: "session.state.changed",
      ...(yield* deps.makeEventStamp()),
      sessionEpoch,
      provider: PROVIDER,
      threadId: input.threadId,
      payload: { state: "ready", reason: "Cursor ACP session ready" },
    });
    yield* deps.offerRuntimeEvent({
      type: "thread.started",
      ...(yield* deps.makeEventStamp()),
      sessionEpoch,
      provider: PROVIDER,
      threadId: input.threadId,
      payload: { providerThreadId: started.sessionId },
    });

    return session;
  });
}
