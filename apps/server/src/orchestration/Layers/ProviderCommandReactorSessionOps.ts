import { isScopedPeerRequest } from "../../workspace-access/WorkspaceTaskIntent.ts";
import { workspaceReferenceRefusal } from "../../workspace-access/WorkspaceProviderPolicy.ts";
import { publishPeerObservation } from "./ProviderCommandReactorSessionOps.userTurn.ts";
import { ClaudeDestinationRuntime } from "../../provider/Layers/Claude/Adapter.destination.ts";
import { CopilotDestinationRuntime } from "../../provider/Layers/Copilot/Adapter.destination.ts";
import { PiDestinationRuntime } from "../../provider/Layers/Pi/Adapter.destination.ts";
import { isolatedStart } from "../../workspace-access/WorkspaceTurnRuntime.ts";
import { CodexDestinationRuntime } from "../../provider/Layers/Codex/Adapter.destination.ts";
import { isRoutableProviderSelection } from "../../provider/providerSelectionCompatibility.ts";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderKind,
  type ProviderSession,
  ThreadId,
} from "@bigbud/contracts";
import { Effect, Equal, Schema } from "effect";
import { providerAttachmentIssue } from "@bigbud/shared/providerAttachments";
import {
  isReadOnlyProviderThread,
  getProviderReadOnlyMessage,
  getReadOnlyThreadProvider,
} from "@bigbud/shared/providerLifecycle";

import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { resolveProviderSessionExecutionTargets } from "../../provider/providerSessionExecutionTargets.ts";
import { ProviderValidationError } from "../../provider/Errors.ts";
import { resolveDefaultChatCwd } from "../../ws/serverSettings.ts";
import { mapProviderSessionStatusToOrchestrationStatus } from "./ProviderCommandReactorHelpers.ts";
import { startProviderSession } from "./ProviderCommandReactorSessionOps.start.ts";
import { assertActiveV2SessionLocation } from "./ProviderCommandReactorSessionOps.activeLocation.ts";
import { canonicalLocalSessionCwd } from "./ProviderCommandReactorSessionOps.canonicalCwd.ts";
import {
  ongoingProviderWorkError,
  capturedModelSelectionError,
  resolveTurnExecutionSettings,
  type EnsureSessionOptions,
} from "./ProviderCommandReactorSessionOps.settings.ts";
import type {
  SendTurnForThreadInput,
  SessionOpServices,
} from "./ProviderCommandReactorSessionOps.types.ts";

import { sendTurnAttempt } from "./ProviderCommandReactorSessionOps.send.ts";
import { withTurnStartRecovery } from "./ProviderCommandReactorSessionOps.recovery.turnStart.ts";
import { getOrchestrationThreadWithReadModel } from "../Services/OrchestrationEngine.ts";

export const ensureSessionForThread = (services: SessionOpServices) =>
  Effect.fn("ensureSessionForThread")(function* (
    threadId: ThreadId,
    createdAt: string,
    options?: EnsureSessionOptions,
  ) {
    const {
      orchestrationEngine,
      providerService,
      threadModelSelections,
      capabilityContextStates,
      setThreadSession,
    } = services;
    const { readModel, thread } = yield* getOrchestrationThreadWithReadModel(
      orchestrationEngine,
      threadId,
    );
    if (!thread) {
      return yield* Effect.die(new Error(`Thread '${threadId}' was not found in read model.`));
    }
    if (isReadOnlyProviderThread(thread)) {
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.ensureSessionForThread",
        issue: getProviderReadOnlyMessage(getReadOnlyThreadProvider(thread)),
      });
    }
    if (!isRoutableProviderSelection(thread.modelSelection)) {
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.ensureSessionForThread",
        issue: `Provider '${thread.modelSelection.provider}' is unavailable in this bigbud build.`,
      });
    }
    const desiredRuntimeMode = options?.runtimeMode ?? thread.runtimeMode;
    const currentProvider: import("@bigbud/contracts").ProviderKind | undefined = Schema.is(
      ProviderKind,
    )(thread.session?.providerName)
      ? thread.session.providerName
      : undefined;
    const requestedModelSelection = options?.modelSelection;
    const threadProvider: import("@bigbud/contracts").ProviderKind =
      currentProvider ?? thread.modelSelection.provider;
    const preferredProvider: import("@bigbud/contracts").ProviderKind =
      requestedModelSelection !== undefined && requestedModelSelection.provider !== threadProvider
        ? requestedModelSelection.provider
        : (currentProvider ?? threadProvider);
    const desiredModelSelection = requestedModelSelection ?? thread.modelSelection;
    if (
      requestedModelSelection !== undefined &&
      requestedModelSelection.provider !== threadProvider
    ) {
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.ensureSessionForThread",
        issue: `Thread '${threadId}' cannot switch to '${requestedModelSelection.provider}' while bound to '${threadProvider}'.`,
      });
    }
    const serverSettings = yield* services.serverSettingsService.getSettings.pipe(
      Effect.catch(() => Effect.succeed(DEFAULT_SERVER_SETTINGS)),
    );
    const requestedCwd =
      options?.workspaceCwd ??
      resolveThreadWorkspaceCwd({
        thread,
        projects: readModel.projects,
        defaultChatCwd: resolveDefaultChatCwd(serverSettings),
      }) ??
      (preferredProvider === "opencodeV2" ? undefined : resolveDefaultChatCwd(serverSettings));
    if (
      !requestedCwd ||
      (preferredProvider === "opencodeV2" &&
        !readModel.projects.some(
          (project) => project.id === thread.projectId && !project.deletedAt,
        ))
    ) {
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.ensureSessionForThread",
        issue: `Thread '${threadId}' has no canonical native Location; no local/private fallback.`,
      });
    }
    const resolveActiveSession = (tId: ThreadId) =>
      providerService
        .listSessions()
        .pipe(Effect.map((sessions) => sessions.find((session) => session.threadId === tId)));
    const start = (input?: {
      readonly resumeCursor?: unknown;
      readonly fresh?: boolean;
      readonly preserveExistingBinding?: boolean;
    }) =>
      startProviderSession({
        services: {
          providerService,
          setThreadSession,
          assertRuntimeStartAllowed: services.assertRuntimeStartAllowed,
        },
        thread,
        threadId,
        createdAt,
        provider: preferredProvider,
        modelSelection: desiredModelSelection,
        runtimeMode: desiredRuntimeMode,
        cwd: effectiveCwd,
        ...(input?.fresh ? { fresh: true } : {}),
        ...(input?.preserveExistingBinding ? { preserveExistingBinding: true } : {}),
        ...(input?.resumeCursor !== undefined ? { resumeCursor: input.resumeCursor } : {}),
      });
    const bindSessionToThread = (session: ProviderSession) =>
      setThreadSession({
        threadId,
        session: {
          threadId,
          status: mapProviderSessionStatusToOrchestrationStatus(session.status),
          providerName: session.provider,
          runtimeMode: desiredRuntimeMode,
          activeTurnId: null,
          lastError: session.lastError ?? null,
          updatedAt: session.updatedAt,
        },
        createdAt,
        ...(session.sessionEpoch !== undefined
          ? { expectedSessionEpoch: session.sessionEpoch }
          : {}),
      });

    const activeSession = yield* resolveActiveSession(threadId);
    // An explicit dispatch workspace is already canonical; thread defaults may be aliases.
    const effectiveCwd =
      options?.workspaceCwd !== undefined
        ? requestedCwd
        : yield* canonicalLocalSessionCwd(
            requestedCwd,
            resolveProviderSessionExecutionTargets(thread),
          );
    yield* assertActiveV2SessionLocation(activeSession, effectiveCwd, {
      ...resolveProviderSessionExecutionTargets(thread),
      stateDir: services.serverConfig.stateDir,
    });
    // Per-turn callers always supply their resolved runtime. Preserve existing
    // explicit session-reconfiguration behavior when no turn override is given.
    const ongoingWorkError =
      options?.runtimeMode !== undefined
        ? ongoingProviderWorkError(thread, activeSession)
        : undefined;
    const existingSessionThreadId =
      thread.session && thread.session.status !== "stopped" && activeSession ? thread.id : null;
    if (existingSessionThreadId) {
      const runtimeModeChanged = desiredRuntimeMode !== activeSession?.runtimeMode;
      // V2's canonical Location assertion above accepts equivalent path aliases.
      const workspaceChanged =
        currentProvider !== "opencodeV2" &&
        ((activeSession?.cwd !== undefined && activeSession.cwd !== effectiveCwd) ||
          (options?.workspaceCwd !== undefined && activeSession?.cwd === undefined));
      const providerChanged =
        requestedModelSelection !== undefined &&
        requestedModelSelection.provider !== currentProvider;
      const sessionModelSwitch =
        currentProvider === undefined
          ? "in-session"
          : (yield* providerService.getCapabilities(currentProvider)).sessionModelSwitch;
      const capturedModelError = capturedModelSelectionError({
        modelSelection: desiredModelSelection,
        activeSession,
        sessionModelSwitch,
        requireExactModel: options?.requireExactModel ?? false,
      });
      if (capturedModelError) return yield* capturedModelError;
      const modelChanged =
        requestedModelSelection !== undefined &&
        requestedModelSelection.model !== activeSession?.model;
      const shouldRestartForModelChange = modelChanged && sessionModelSwitch === "restart-session";
      const previousModelSelection = threadModelSelections.get(threadId);
      const shouldRestartForModelSelectionChange =
        currentProvider === "claudeAgent" &&
        requestedModelSelection !== undefined &&
        !Equal.equals(previousModelSelection, requestedModelSelection);

      if (
        !runtimeModeChanged &&
        !workspaceChanged &&
        !providerChanged &&
        !shouldRestartForModelChange &&
        !shouldRestartForModelSelectionChange
      ) {
        // The synchronous start projection uses thread defaults. Reconcile it
        // with the reused live runtime without advancing the session epoch.
        if (activeSession && thread.session?.runtimeMode !== desiredRuntimeMode) {
          if (ongoingWorkError) return yield* ongoingWorkError;
          yield* bindSessionToThread(activeSession);
        }
        return existingSessionThreadId;
      }

      if (ongoingWorkError) return yield* ongoingWorkError;

      const resumeCursor =
        workspaceChanged || providerChanged || shouldRestartForModelChange
          ? undefined
          : (activeSession?.resumeCursor ?? undefined);
      yield* Effect.logInfo("provider command reactor restarting provider session", {
        threadId,
        existingSessionThreadId,
        currentProvider,
        desiredProvider: desiredModelSelection.provider,
        currentRuntimeMode: activeSession?.runtimeMode,
        desiredRuntimeMode,
        runtimeModeChanged,
        providerChanged,
        modelChanged,
        shouldRestartForModelChange,
        shouldRestartForModelSelectionChange,
        hasResumeCursor: resumeCursor !== undefined,
      });
      const restartedSession = yield* start({
        ...(workspaceChanged ? { fresh: true } : { preserveExistingBinding: true }),
        ...(resumeCursor !== undefined ? { resumeCursor } : {}),
      });
      capabilityContextStates.delete(threadId);
      yield* Effect.logInfo("provider command reactor restarted provider session", {
        threadId,
        previousSessionId: existingSessionThreadId,
        restartedSessionThreadId: restartedSession.threadId,
        provider: restartedSession.provider,
        runtimeMode: restartedSession.runtimeMode,
      });
      yield* bindSessionToThread(restartedSession);
      return restartedSession.threadId;
    }

    if (ongoingWorkError) return yield* ongoingWorkError;

    const startedSession = yield* start(
      options?.restartFreshIfInactive
        ? { fresh: true }
        : options?.resumeCursor !== undefined
          ? { resumeCursor: options.resumeCursor }
          : undefined,
    );
    capabilityContextStates.delete(threadId);
    yield* bindSessionToThread(startedSession);
    return startedSession.threadId;
  });

export const sendTurnForThread = (services: SessionOpServices) =>
  Effect.fn("sendTurnForThread")(function* (input: SendTurnForThreadInput) {
    const thread = yield* services.resolveThread(input.threadId);
    if (!thread) return;
    if (isReadOnlyProviderThread(thread)) {
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.sendTurnForThread",
        issue: getProviderReadOnlyMessage(getReadOnlyThreadProvider(thread)),
      });
    }
    const effectiveInput = { ...input, ...resolveTurnExecutionSettings(thread, input) };
    const attachmentIssue =
      providerAttachmentIssue(
        thread.session?.providerName ?? effectiveInput.modelSelection.provider,
        input.attachments,
      ) ?? providerAttachmentIssue(effectiveInput.modelSelection.provider, input.attachments);
    if (attachmentIssue)
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.sendTurnForThread",
        issue: attachmentIssue,
      });
    const isolated = yield* isolatedStart(
      thread,
      effectiveInput.modelSelection.provider,
      effectiveInput.runtimeMode,
      services.workspaceCoordinator,
    );
    if (!isolated && isScopedPeerRequest(input.messageText))
      return yield* new ProviderValidationError({
        operation: "ProviderCommandReactor.sendTurnForThread",
        issue:
          "A paired file inspection requires an isolated coordinator. No ordinary worker or provider was started.",
      });
    if (!isolated) {
      const fallback = services.workspaceFallback
        ? yield* services.workspaceFallback.run({
            thread,
            provider: effectiveInput.modelSelection.provider,
            requestMessageId: input.requestMessageId,
            attachments: input.attachments,
          })
        : null;
      if (fallback) {
        // The started threads still report back through their watches.
        if (!(yield* publishPeerObservation(services, input, fallback.notice)))
          yield* Effect.logWarning("workspace fallback notice not published; turn changed", {
            threadId: input.threadId,
          });
        return;
      }
      for (const attachment of input.attachments ?? []) {
        if (attachment.type === "path" && attachment.workspace)
          return yield* new ProviderValidationError({
            operation: "ProviderCommandReactor.sendTurnForThread",
            issue: workspaceReferenceRefusal(
              effectiveInput.modelSelection.provider,
              attachment.workspace.hostLabel,
              attachment.name,
            ),
          });
      }
    }
    yield* withTurnStartRecovery({
      isolated: isolated !== null,
      threadId: input.threadId,
      provider: effectiveInput.modelSelection.provider,
      providerService: services.providerService,
      orchestrationEngine: services.orchestrationEngine,
      states: services.capabilityContextStates,
      attempt: (recovery, dispatch) =>
        sendTurnAttempt(
          services,
          ensureSessionForThread(services),
        )({ ...effectiveInput, ...(recovery ? { recovery } : {}), dispatch }),
    }).pipe(
      Effect.provideService(
        CodexDestinationRuntime,
        isolated && !("provider" in isolated) ? isolated : null,
      ),
      Effect.provideService(
        ClaudeDestinationRuntime,
        isolated && "provider" in isolated && isolated.provider === "claudeAgent" ? isolated : null,
      ),
      Effect.provideService(
        CopilotDestinationRuntime,
        isolated && "provider" in isolated && isolated.provider === "copilot" ? isolated : null,
      ),
      Effect.provideService(
        PiDestinationRuntime,
        isolated && "provider" in isolated && isolated.provider === "pi" ? isolated : null,
      ),
    );
  });

export { maybeGenerateAndRenameWorktreeBranchForFirstTurn } from "./ProviderCommandReactorSessionOps.firstTurn.ts";
export { maybeGenerateThreadTitleForFirstTurn } from "./ProviderCommandReactorSessionOps.title.ts";
