/**
 * Antigravity `startSession` (plan Phase 3, adapter behaviour 1–3 and 6).
 *
 * Local targets only: a remote runtime or workspace is refused before anything is spawned. One
 * `agy acp` process per session (G11 decision). A cursor start stops the process the adapter
 * still owns for the thread, then resumes through `session/resume` with the strict failure
 * policy; any resume failure is `session-dead`. Sign-in failures are `auth-or-quota`.
 *
 * Structure follows `Layers/Devin/Adapter.startSession.ts`.
 *
 * @module AntigravityAdapter.startSession
 */
import {
  type AntigravitySettings,
  type ApprovalRequestId,
  type ProviderSession,
  type ThreadId,
} from "@bigbud/contracts";
import { Effect, Exit, Scope } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { prepareAcpThreadOrchestrationBridge } from "../../../orchestration-tools/orchestrationMcpBridge.session.ts";
import { isLocalProviderRuntimeTarget } from "../../../provider-runtime/providerRuntimeTarget.ts";
import { isLocalWorkspaceTarget } from "../../../workspace-target/workspaceTarget.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterValidationError,
  type ProviderAdapterError,
} from "../../Errors.ts";
import type { PendingApproval, PendingUserInput } from "../../acp/acpPendingRequests.ts";
import { noteAcpOutOfTurnActivity } from "../../acp/AcpProviderTurns.ts";
import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import { routeAcpRequest } from "../../acp/AcpSubagents.adapter.ts";
import { makeAntigravityAcpRuntime } from "../../acp/AntigravityAcpSupport.ts";
import { applyAntigravityModelSelection } from "../../acp/AntigravityAcpSupport.model.ts";
import { makeAntigravityUpdateStepsTracker } from "../../acp/AntigravityProtocol.plans.ts";
import { initialAcpTurnState } from "../../acp/AcpTurnSettlement.ts";
import { resolveProviderExecutionContext } from "../../providerExecutionContext.ts";
import type { AntigravityAdapterShape } from "../../Services/Antigravity/Adapter.ts";
import type { AntigravityProviderShape } from "../../Services/Antigravity/Provider.ts";
import {
  ANTIGRAVITY_RESUME_VERSION,
  PROVIDER,
  applyAntigravityMode,
  mapAntigravityModelSelectionError,
  mapAntigravityStartError,
  parseAntigravityResume,
  reportAntigravitySignIn,
  type AntigravityRuntimeEventDeps,
  type AntigravitySessionContext,
} from "./Adapter.helpers.ts";
import { makeAntigravityPermissionHandler } from "./Adapter.permissions.ts";
import { makeAntigravityElicitationHandler } from "./Adapter.questions.ts";
import { forkAntigravityNotificationFiber } from "./Adapter.startSession.events.ts";

export interface AntigravityStartSessionDeps extends AntigravityRuntimeEventDeps {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly serverConfig: {
    readonly stateDir: string;
    readonly host: string | undefined;
    readonly port: number;
  };
  readonly profileDirectory: string;
  readonly sessions: Map<ThreadId, AntigravitySessionContext>;
  readonly notificationScope: Scope.Scope;
  readonly stopSessionInternal: (ctx: AntigravitySessionContext) => Effect.Effect<void>;
  readonly getSettings: (
    threadId: ThreadId,
  ) => Effect.Effect<AntigravitySettings, ProviderAdapterProcessError>;
  /** Creates the private profile (D2); called before every spawn. */
  readonly prepareProfile: (threadId: ThreadId) => Effect.Effect<void, ProviderAdapterError>;
  readonly provider: Pick<
    AntigravityProviderShape,
    "observeSessionConfigOptions" | "reportSignInRequired"
  >;
  readonly nowIso: Effect.Effect<string>;
}

const validationError = (issue: string) =>
  new ProviderAdapterValidationError({ provider: PROVIDER, operation: "startSession", issue });

export function makeAntigravityStartSessionEffect(
  deps: AntigravityStartSessionDeps,
  input: Parameters<AntigravityAdapterShape["startSession"]>[0],
) {
  return Effect.gen(function* () {
    if (input.provider !== undefined && input.provider !== PROVIDER) {
      return yield* validationError(
        `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
      );
    }
    const cwd = input.cwd?.trim();
    if (!cwd) return yield* validationError("cwd is required and must be non-empty.");
    const executionContext = resolveProviderExecutionContext({
      providerRuntimeExecutionTargetId: input.providerRuntimeExecutionTargetId,
      workspaceExecutionTargetId: input.workspaceExecutionTargetId,
      executionTargetId: input.executionTargetId,
      cwd,
    });
    if (
      !isLocalProviderRuntimeTarget(executionContext.providerRuntimeTarget) ||
      !isLocalWorkspaceTarget(executionContext.workspaceTarget)
    ) {
      return yield* validationError(
        "Antigravity runs only on this machine with a local workspace; remote targets are not supported.",
      );
    }

    const sessionEpoch = input.sessionEpoch ?? 0;
    const modelSelection =
      input.modelSelection?.provider === PROVIDER ? input.modelSelection : undefined;
    const resumeSessionId = parseAntigravityResume(input.resumeCursor)?.sessionId;
    // Two agy processes must never hold one native session.
    const existing = deps.sessions.get(input.threadId);
    if (existing && !existing.stopped) yield* deps.stopSessionInternal(existing);

    const settings = yield* deps.getSettings(input.threadId);
    yield* deps.prepareProfile(input.threadId);

    const pendingApprovals = new Map<ApprovalRequestId, PendingApproval>();
    const pendingUserInputs = new Map<ApprovalRequestId, PendingUserInput>();
    const sessionScope = yield* Scope.make("sequential");
    let sessionScopeTransferred = false;
    yield* Effect.addFinalizer(() =>
      sessionScopeTransferred ? Effect.void : Scope.close(sessionScope, Exit.void),
    );
    let ctx: AntigravitySessionContext | undefined;
    let runtime: AcpSessionRuntimeShape | undefined;
    const getActiveTurnId = () => (ctx?.stopped ? undefined : ctx?.activeTurnId);
    const providerTurnDeps = {
      provider: PROVIDER,
      nowIso: deps.nowIso,
      makeEventStamp: deps.makeEventStamp,
      offerRuntimeEvent: deps.offerRuntimeEvent,
    };
    const questionDeps = {
      threadId: input.threadId,
      sessionEpoch,
      pendingUserInputs,
      getActiveTurnId,
      makeEventStamp: deps.makeEventStamp,
      offerRuntimeEvent: deps.offerRuntimeEvent,
      routeRequest: (params: unknown) => routeAcpRequest(runtime ?? {}, params),
      // Root work after the prompt returned is agy's own turn (plan Phase 4 step 7).
      openProviderTurn: () =>
        ctx && !ctx.stopped && runtime?.subagents?.isOutOfTurn()
          ? noteAcpOutOfTurnActivity(providerTurnDeps, ctx)
          : Effect.succeed(undefined),
    };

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
          detail: "Failed to prepare Antigravity thread orchestration bridge.",
          cause,
        }),
    });
    const cleanupBridge = Effect.promise(() => orchestration.bridge.cleanup());
    const mapStart = Effect.mapError((cause: import("effect-acp/errors").AcpError) =>
      mapAntigravityStartError({
        threadId: input.threadId,
        resuming: resumeSessionId !== undefined,
        cause,
      }),
    );
    const reportSignIn = reportAntigravitySignIn(deps.provider.reportSignInRequired);

    const acp = yield* makeAntigravityAcpRuntime({
      childProcessSpawner: deps.childProcessSpawner,
      binaryPath: settings.binaryPath,
      profileDirectory: deps.profileDirectory,
      cwd,
      mcpServers: orchestration.mcpServers,
      ...(resumeSessionId ? { resumeSessionId } : {}),
      onElicitation: makeAntigravityElicitationHandler(questionDeps),
    }).pipe(
      Effect.provideService(Scope.Scope, sessionScope),
      mapStart,
      Effect.onError(() => cleanupBridge),
    );
    runtime = acp;

    const started = yield* Effect.gen(function* () {
      yield* acp.handleRequestPermission(
        makeAntigravityPermissionHandler({
          ...questionDeps,
          acp,
          pendingApprovals,
          runtimeMode: input.runtimeMode,
          roots: { cwd },
        }),
      );
      return yield* acp.start();
    }).pipe(
      mapStart,
      reportSignIn,
      Effect.onError(() => cleanupBridge),
    );

    // A new session starts in `default`; after a resume the saved selection is re-applied (#1460).
    const selection = yield* Effect.gen(function* () {
      yield* applyAntigravityMode(acp, undefined, input.providerModeSelection).pipe(
        Effect.mapError((cause) =>
          mapAntigravityModelSelectionError(input.threadId, "startSession", cause),
        ),
      );
      return yield* applyAntigravityModelSelection({
        runtime: acp,
        model: modelSelection?.model,
        modelOptions: modelSelection?.options,
        mapError: ({ cause }) =>
          mapAntigravityModelSelectionError(input.threadId, "startSession", cause),
      });
    }).pipe(
      reportSignIn,
      Effect.onError(() => cleanupBridge),
    );
    yield* deps.provider.observeSessionConfigOptions(yield* acp.getConfigOptions);

    const now = yield* deps.nowIso;
    const session = {
      provider: PROVIDER,
      status: "ready",
      runtimeMode: input.runtimeMode,
      cwd,
      providerRuntimeExecutionTargetId:
        executionContext.executionTargets.providerRuntimeExecutionTargetId,
      workspaceExecutionTargetId: executionContext.executionTargets.workspaceExecutionTargetId,
      ...(selection.model !== undefined ? { model: selection.model } : {}),
      threadId: input.threadId,
      sessionEpoch,
      resumeCursor: { schemaVersion: ANTIGRAVITY_RESUME_VERSION, sessionId: started.sessionId },
      createdAt: now,
      updatedAt: now,
    } satisfies ProviderSession;

    const context: AntigravitySessionContext = {
      threadId: input.threadId,
      sessionEpoch,
      session,
      scope: sessionScope,
      acp,
      orchestrationBridgeCleanup: orchestration.bridge.cleanup,
      notificationFiber: undefined,
      pendingApprovals,
      pendingUserInputs,
      turns: [],
      profileDirectory: deps.profileDirectory,
      nativeSessionId: started.sessionId,
      updateSteps: makeAntigravityUpdateStepsTracker(),
      lastPlanFingerprint: undefined,
      activeTurnId: undefined,
      ...initialAcpTurnState(),
      awaitingFirstPrompt: resumeSessionId !== undefined,
      resumedTurnCancelled: false,
      idleUpdateCount: 0,
      stopped: false,
    };
    ctx = context;
    context.notificationFiber = yield* forkAntigravityNotificationFiber(
      deps,
      context,
      deps.notificationScope,
    );
    deps.sessions.set(input.threadId, context);
    sessionScopeTransferred = true;

    const event = { sessionEpoch, provider: PROVIDER, threadId: input.threadId } as const;
    yield* deps.offerRuntimeEvent({
      type: "session.started",
      ...(yield* deps.makeEventStamp()),
      ...event,
      payload: { resume: started.initializeResult },
    });
    yield* deps.offerRuntimeEvent({
      type: "session.state.changed",
      ...(yield* deps.makeEventStamp()),
      ...event,
      payload: { state: "ready", reason: "Antigravity ACP session ready" },
    });
    yield* deps.offerRuntimeEvent({
      type: "thread.started",
      ...(yield* deps.makeEventStamp()),
      ...event,
      payload: { providerThreadId: started.sessionId },
    });
    return session;
  });
}
