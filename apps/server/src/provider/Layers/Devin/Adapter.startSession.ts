import { acpAutoApproval } from "../../acp/acpLiveModes.ts";
import { type ProviderRuntimeEvent, type ThreadId } from "@bigbud/contracts";
import { Effect, Exit, Scope } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { initialAcpTurnState } from "../../acp/AcpTurnSettlement.ts";
import { type DevinAdapterShape } from "../../Services/Devin/Adapter.ts";
import type { RemoteAgentPtyResolver } from "../../../remote-agent/remoteAgentPtyAdapter.ts";
import { prepareAcpThreadOrchestrationBridge } from "../../../orchestration-tools/orchestrationMcpBridge.session.ts";
import { prepareAcpRemoteWorkspaceSession } from "../AcpRemoteWorkspace.session.ts";
import {
  type DevinAdapterLiveOptions,
  type DevinEventStamp,
  type DevinSessionContext,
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
  makeDevinAcpRuntime,
  DEVIN_RESUME_VERSION,
  PROVIDER,
  applyRequestedSessionConfiguration,
  parseDevinResume,
  selectAutoApprovedPermissionOption,
} from "./Adapter.helpers.ts";
import { forkNotificationFiber, logNative } from "./Adapter.startSession.events.ts";
import { DEVIN_ELICITATION_CAPABILITIES } from "./Adapter.elicitation.logic.ts";
import { registerDevinElicitationHandler } from "./Adapter.startSession.elicitation.ts";

interface StartSessionDeps {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly nativeEventLogger: DevinAdapterLiveOptions["nativeEventLogger"] | undefined;
  readonly remoteAgentPtyResolver: RemoteAgentPtyResolver | undefined;
  readonly sessionFsOwner?: DevinAdapterLiveOptions["sessionFsOwner"];
  readonly remoteWorkspaceReadinessProbe: DevinAdapterLiveOptions["remoteWorkspaceReadinessProbe"];
  readonly serverConfig: {
    readonly stateDir: string;
    readonly host: string | undefined;
    readonly port: number;
  };
  readonly sessions: Map<ThreadId, DevinSessionContext>;
  readonly notificationScope: Scope.Scope;
  readonly stopSessionInternal: (ctx: DevinSessionContext) => Effect.Effect<void>;
  readonly getDevinSettings: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Parameters<typeof makeDevinAcpRuntime>[0]["devinSettings"],
    ProviderAdapterProcessError
  >;
  readonly makeEventStamp: () => Effect.Effect<DevinEventStamp>;
  readonly offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.Effect<void>;
  readonly nowIso: Effect.Effect<string>;
}

export function makeStartSessionEffect(
  deps: StartSessionDeps,
  input: Parameters<DevinAdapterShape["startSession"]>[0],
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
    const devinModelSelection =
      input.modelSelection?.provider === "devin" ? input.modelSelection : undefined;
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
    let ctx!: DevinSessionContext;

    const acpNativeLoggers = makeAcpNativeLoggers({
      nativeEventLogger: deps.nativeEventLogger,
      provider: PROVIDER,
      threadId: input.threadId,
    });
    const devinSettings = yield* deps.getDevinSettings(input.threadId);
    const resumeSessionId = parseDevinResume(input.resumeCursor)?.sessionId;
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
          detail: "Failed to prepare Devin thread orchestration bridge.",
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
    const acp = yield* makeDevinAcpRuntime({
      devinSettings,
      childProcessSpawner: deps.childProcessSpawner,
      cwd: workspaceSession.sessionCwd,
      spawnCwd: workspaceSession.processCwd,
      // Devin only offers ask_user_question to clients that advertise form elicitation.
      clientCapabilities: {
        ...workspaceSession.remoteBridge?.clientCapabilities,
        elicitation: DEVIN_ELICITATION_CAPABILITIES,
      },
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
            }),
          );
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
      yield* registerDevinElicitationHandler({
        acp,
        threadId: input.threadId,
        sessionEpoch,
        pendingUserInputs,
        nativeEventLogger: deps.nativeEventLogger,
        getActiveTurnId: () => ctx?.activeTurnId,
        makeEventStamp: deps.makeEventStamp,
        offerRuntimeEvent: deps.offerRuntimeEvent,
      });
      const session = yield* acp.start();
      workspaceSession.remoteBridge?.bindCaller?.(session.sessionId);
      return session;
    }).pipe(
      Effect.mapError((error) =>
        mapAcpToAdapterError(PROVIDER, input.threadId, "session/start", error),
      ),
      Effect.onError(() => Effect.promise(workspaceSession.cleanup)),
    );

    yield* applyRequestedSessionConfiguration({
      runtime: acp,
      runtimeMode: input.runtimeMode,
      interactionMode: undefined,
      providerModeSelection: input.providerModeSelection,
      modelSelection: devinModelSelection,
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
      model: devinModelSelection?.model,
      threadId: input.threadId,
      sessionEpoch,
      resumeCursor: {
        schemaVersion: DEVIN_RESUME_VERSION,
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
      payload: { state: "ready", reason: "Devin ACP session ready" },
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
