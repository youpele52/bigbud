import { hostname } from "node:os";
import { selectProviderAttachments } from "./ProviderCommandReactorHandlers.attachments.ts";
import { adapterProviderModeSelection } from "../providerModeCommand.ts";
import { WorkspaceTurn } from "../../workspace-access/WorkspaceTurn.ts";
import { prepareWorkspaceTurn } from "../../workspace-access/WorkspaceTurnRuntime.ts";
import { captureVoiceDispatch } from "../../voice/summaryDispatch.ts";
import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts";
import { Effect } from "effect";

import { BIGBUD_CAPABILITY_CATALOG } from "../../capabilities/BigbudCapabilityTracks.ts";
import { providerSupportsDelegatedModelChoice } from "../../orchestration-tools/threadOrchestrationBridge.shared.ts";
import { OrchestrationCommandInvariantError } from "../Errors.ts";
import { buildResumedTurnInput, toNonEmptyProviderInput } from "./ProviderCommandReactorHelpers.ts";
import {
  prependThreadContextToProviderInput,
  resolveAndExportThreadContextPath,
} from "./ProviderCommandReactorSessionOps.threadContext.ts";
import { appendReferencedContextToProviderInput } from "./ProviderCommandReactorSessionOps.projectContext.ts";
import { shouldRebuildProviderContextFromTranscript } from "./ProviderCommandReactorSessionOps.context.ts";
import {
  prependCapabilityContextToProviderInput,
  createProviderCapabilityContextState,
} from "./ProviderCommandReactorSessionOps.capabilityContext.ts";
import { prepareResourceContext } from "./ProviderCommandReactorSessionOps.resourceContext.ts";
import { getSystemResources } from "../../orchestration-tools/ThreadSystemResourcesTool.ts";
import { rolloverProviderSessionAtHighWater } from "./ProviderCommandReactorSessionOps.recovery.ts";
import type { ensureSessionForThread } from "./ProviderCommandReactorSessionOps.ts";
import { checkTurnAdmission } from "./ProviderCommandReactorSessionOps.admission.ts";
import {
  capturedModelSelectionError,
  type ResolvedTurnExecutionSettings,
} from "./ProviderCommandReactorSessionOps.settings.ts";
import type {
  SendTurnForThreadInput,
  SessionOpServices,
} from "./ProviderCommandReactorSessionOps.types.ts";
import { shouldStampRunningSessionAfterSend } from "./ProviderCommandReactorSessionOps.send.stamp.ts";
import { resolveExactDelegatedAcpEffort } from "./ProviderCommandReactorSessionOps.send.acpEffort.ts";
import { ExactDelegatedAcpEffort } from "../../provider/acp/acpSessionEffort.ts";
import { isLiveProviderSessionIdle } from "../../provider/liveProviderSessionIdle.ts";
import { buildThreadReconciliationCommand } from "./ProviderRuntimeIngestion.reconcile.ts";
import type { TurnStartRecoveryAttempt } from "./ProviderCommandReactorSessionOps.recovery.turnStart.ts";
import type { TurnStartDispatchPhase } from "./ProviderCommandReactorSessionOps.recovery.dispatch.phase.ts";
import {
  publishPeerObservation,
  recordSubmittedUserTurn,
} from "./ProviderCommandReactorSessionOps.userTurn.ts";
import {
  prepareTurnWorkspaceDispatch,
  verifyTurnWorkspaceBeforeDispatch,
} from "./ProviderCommandReactorSessionOps.send.workspace.ts";

export const sendTurnAttempt = (
  services: SessionOpServices,
  ensureSession: ReturnType<typeof ensureSessionForThread>,
) =>
  Effect.fn("sendTurnAttempt")(function* (
    input: SendTurnForThreadInput &
      ResolvedTurnExecutionSettings & {
        readonly recovery?: TurnStartRecoveryAttempt;
        /** Marked immediately before the provider send: later failures may have been accepted. */
        readonly dispatch?: TurnStartDispatchPhase;
        /** Cross-workspace isolated turn: attached projects are never directly readable. */
        readonly isolated?: boolean;
      },
  ) {
    const { providerService, setThreadSession, threadModelSelections, resolveThread } = services;
    const requestedThread = yield* resolveThread(input.threadId);
    if (!requestedThread) return;
    const bootstrapThread =
      input.bootstrapSourceThreadId !== undefined
        ? ((yield* resolveThread(input.bootstrapSourceThreadId)) ?? null)
        : null;
    if (input.bootstrapSourceThreadId !== undefined) {
      if (!bootstrapThread) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: "thread.turn.start",
          detail: `Bootstrap source thread '${input.bootstrapSourceThreadId}' does not exist.`,
        });
      }
      if (bootstrapThread.projectId !== requestedThread.projectId) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: "thread.turn.start",
          detail: `Bootstrap source thread '${input.bootstrapSourceThreadId}' must belong to project '${requestedThread.projectId}'.`,
        });
      }
    }
    const normalizedAttachments = input.attachments ?? [];
    let activeSession = yield* providerService
      .listSessions()
      .pipe(
        Effect.map((sessions) => sessions.find((session) => session.threadId === input.threadId)),
      );
    const admission = yield* checkTurnAdmission(services, requestedThread, activeSession);
    if (!admission) return;
    const thread = admission.thread;
    activeSession = admission.activeSession;

    const { dispatchWorkspace, workspaceChanged, workspaceNotice } =
      yield* prepareTurnWorkspaceDispatch({
        services,
        thread,
        request: input,
        activeSession,
      });

    activeSession = yield* rolloverProviderSessionAtHighWater({
      providerService,
      states: services.capabilityContextStates,
      threadId: input.threadId,
      sessionEpoch: thread.session?.sessionEpoch ?? 0,
      activeSession,
      activities: thread.activities,
    });
    // A revive resumes the provider's own history, so it must not replay the transcript.
    const reviving = input.recovery?.mode === "revive";
    const shouldBootstrapFromTranscript =
      !reviving &&
      shouldRebuildProviderContextFromTranscript({
        provider: input.modelSelection.provider,
        thread,
        bootstrapThread,
        activeSession,
        messageText: input.messageText,
        attachments: normalizedAttachments,
        ...(dispatchWorkspace ? { workspaceCwd: dispatchWorkspace.cwd } : {}),
      });

    const delegatedEffort = resolveExactDelegatedAcpEffort({
      thread,
      selection: input.modelSelection,
      requestMessageId: input.requestMessageId,
    });

    yield* ensureSession(input.threadId, input.createdAt, {
      ...(input.modelSelectionWasCaptured ? { modelSelection: input.modelSelection } : {}),
      runtimeMode: input.runtimeMode,
      requireExactModel: input.modelSelectionWasCaptured,
      restartFreshIfInactive:
        shouldBootstrapFromTranscript || workspaceChanged || input.recovery?.mode === "fresh",
      ...(input.recovery?.mode === "revive" ? { resumeCursor: input.recovery.resumeCursor } : {}),
      ...(dispatchWorkspace ? { workspaceCwd: dispatchWorkspace.cwd } : {}),
    }).pipe(Effect.provideService(ExactDelegatedAcpEffort, delegatedEffort));
    activeSession = yield* providerService
      .listSessions()
      .pipe(
        Effect.map((sessions) => sessions.find((session) => session.threadId === input.threadId)),
      );
    const sessionModelSwitch =
      activeSession === undefined
        ? "in-session"
        : (yield* providerService.getCapabilities(activeSession.provider)).sessionModelSwitch;
    const capturedModelError = capturedModelSelectionError({
      modelSelection: input.modelSelection,
      activeSession,
      sessionModelSwitch,
      requireExactModel: input.modelSelectionWasCaptured,
    });
    if (capturedModelError) return yield* capturedModelError;
    // Only legacy omission may retain an unsupported adapter's live model.
    const modelForTurn =
      !input.modelSelectionWasCaptured &&
      sessionModelSwitch === "unsupported" &&
      activeSession?.model !== undefined
        ? { ...input.modelSelection, model: activeSession.model }
        : input.modelSelection;
    threadModelSelections.set(input.threadId, modelForTurn);

    yield* resolveAndExportThreadContextPath({
      thread,
      stateDir: services.serverConfig.stateDir,
    });

    const baseInput = shouldBootstrapFromTranscript
      ? buildResumedTurnInput({
          transcriptThread: bootstrapThread ?? thread,
          latestTranscriptMessageText: input.messageText,
          latestProviderInputText: input.providerInputText ?? input.messageText,
        })
      : (input.providerInputText ?? input.messageText);
    const capabilityContextEnabled =
      process.env.BIGBUD_CAPABILITY_CONTEXT_ENABLED?.trim().toLowerCase() !== "false";
    const serverSettings = yield* services.serverSettingsService.getSettings.pipe(
      Effect.catch(() => Effect.succeed(DEFAULT_SERVER_SETTINGS)),
    );
    const providerInputWithCurrentThread = capabilityContextEnabled
      ? prependCapabilityContextToProviderInput({
          providerInputText: baseInput,
          catalog: input.capabilityCatalog ?? BIGBUD_CAPABILITY_CATALOG,
          thread,
          provider: modelForTurn.provider,
          model: modelForTurn.model,
          runtimeMode: input.runtimeMode,
          memoryContext: input.memoryContext ?? "",
          agentBrowserPreference: serverSettings.agentBrowserPreference,
          contextRole: bootstrapThread
            ? "branch"
            : thread.parentThread
              ? "delegated-child"
              : "main",
          states: services.capabilityContextStates,
        })
      : prependThreadContextToProviderInput({
          providerInputText:
            input.memoryContext && input.memoryContext.length > 0
              ? `Relevant persistent bigbud memory:\n${input.memoryContext}\n\n${baseInput}`
              : baseInput,
          threadId: thread.id,
          threadTitle: thread.title,
          computerUseEnabled: serverSettings.computerUseEnabled,
          agentBrowserPreference: serverSettings.agentBrowserPreference,
          serverMode: services.serverConfig.mode,
          supportsDelegatedModelChoice: providerSupportsDelegatedModelChoice(modelForTurn.provider),
        });
    const providerInputWithReferencedThreads = yield* appendReferencedContextToProviderInput({
      providerInputText: providerInputWithCurrentThread ?? "",
      thread,
      activeSession,
      attachments: normalizedAttachments,
      resolveThread,
      engine: services.orchestrationEngine,
      isolated: input.isolated === true,
      serverMode: services.serverConfig.mode,
      hostname: hostname(),
    });
    const resources = yield* getSystemResources({}, true);
    const sessionBeforeTurn = (yield* resolveThread(input.threadId))?.session ?? null;
    const resourceState =
      services.capabilityContextStates.get(thread.id) ?? createProviderCapabilityContextState();
    services.capabilityContextStates.set(thread.id, resourceState);
    const resourceContext = prepareResourceContext(
      resources,
      resourceState.resourceContext,
      JSON.stringify([
        sessionBeforeTurn?.sessionEpoch ?? 0,
        thread.activities.findLast((activity) => activity.kind === "context-compaction")?.id ??
          null,
      ]),
    );
    const normalizedInput = toNonEmptyProviderInput(
      [
        "Always use full absolute filesystem paths on the file's host for Markdown file-link targets, inline file references, and HTML file-link hrefs (including render_html); never use relative paths.",
        workspaceNotice,
        resourceContext.block,
        providerInputWithReferencedThreads,
      ]
        .filter(Boolean)
        .join("\n\n"),
    );

    const providerAttachments = selectProviderAttachments(
      normalizedAttachments,
      modelForTurn.provider,
    );
    if (dispatchWorkspace) {
      activeSession = yield* verifyTurnWorkspaceBeforeDispatch({
        services,
        thread,
        selected: input.nextTurnWorkspace,
        expected: dispatchWorkspace,
      });
    }
    const scoped = yield* prepareWorkspaceTurn(
      services.workspaceCoordinator,
      thread,
      activeSession,
      sessionBeforeTurn?.sessionEpoch ?? 0,
      input.requestMessageId,
    );
    if (scoped && "peerObservation" in scoped && scoped.peerObservation)
      return void (yield* publishPeerObservation(services, input, scoped.notice));
    const pinSummary = captureVoiceDispatch(
      services.serverSettingsService,
      activeSession,
      modelForTurn,
      sessionBeforeTurn?.sessionEpoch ?? 0,
    );
    if (input.dispatch) input.dispatch.dispatched = true;
    const turn = yield* providerService
      .sendTurn({
        threadId: input.threadId,
        ...(input.requestMessageId !== undefined
          ? { requestMessageId: input.requestMessageId }
          : {}),
        ...(scoped
          ? { input: `${scoped.notice}\n\n${normalizedInput ?? ""}` }
          : normalizedInput
            ? { input: normalizedInput }
            : {}),
        ...(providerAttachments.length > 0 ? { attachments: providerAttachments } : {}),
        modelSelection: modelForTurn,
        interactionMode: input.interactionMode,
        ...(input.providerModeSelection
          ? { providerModeSelection: input.providerModeSelection }
          : adapterProviderModeSelection(thread, {
              runtimeMode: activeSession?.runtimeMode,
              interactionMode: input.interactionMode,
            })),
        sessionEpoch: sessionBeforeTurn?.sessionEpoch ?? 0,
      })
      .pipe(
        Effect.provideService(WorkspaceTurn, scoped?.turn ?? null),
        Effect.provideService(ExactDelegatedAcpEffort, delegatedEffort),
      );

    pinSummary?.(turn.turnId);
    if (dispatchWorkspace && input.requestMessageId && services.lastDispatchedWorkspace) {
      yield* services.lastDispatchedWorkspace
        .record({
          threadId: input.threadId,
          messageId: input.requestMessageId,
          workspace: dispatchWorkspace,
          dispatchedAt: new Date().toISOString(),
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("could not persist the last dispatched workspace", {
              threadId: input.threadId,
              messageId: input.requestMessageId,
              cause,
            }),
          ),
        );
    }

    resourceState.resourceContext = resourceContext.next;
    const sessionAfterTurn = (yield* resolveThread(input.threadId))?.session ?? null;
    const liveSession = yield* providerService
      .listSessions()
      .pipe(
        Effect.map((sessions) => sessions.find((session) => session.threadId === input.threadId)),
      );
    const sessionUnchangedSinceSend =
      sessionBeforeTurn !== null &&
      sessionAfterTurn !== null &&
      sessionAfterTurn.status === sessionBeforeTurn.status &&
      sessionAfterTurn.activeTurnId === sessionBeforeTurn.activeTurnId &&
      sessionAfterTurn.updatedAt === sessionBeforeTurn.updatedAt &&
      sessionAfterTurn.providerName === sessionBeforeTurn.providerName &&
      sessionAfterTurn.runtimeMode === sessionBeforeTurn.runtimeMode;

    const stamped = shouldStampRunningSessionAfterSend({
      liveSession,
      sessionAfterTurn,
      sessionUnchangedSinceSend,
    });
    if (stamped) {
      yield* setThreadSession({
        threadId: input.threadId,
        session: {
          threadId: input.threadId,
          status: "running",
          providerName:
            sessionAfterTurn?.providerName ??
            sessionBeforeTurn?.providerName ??
            input.modelSelection.provider,
          runtimeMode:
            sessionAfterTurn?.runtimeMode ?? sessionBeforeTurn?.runtimeMode ?? input.runtimeMode,
          activeTurnId: turn.turnId,
          sessionEpoch: sessionBeforeTurn?.sessionEpoch ?? 0,
          reason: null,
          lastError: null,
          updatedAt: input.createdAt,
        },
        createdAt: input.createdAt,
        expectedSessionEpoch: sessionBeforeTurn?.sessionEpoch ?? 0,
      });
    }
    const providerIdle = liveSession === undefined || isLiveProviderSessionIdle(liveSession);
    if (!stamped && !providerIdle && sessionAfterTurn?.activeTurnId == null) {
      // Not stamped because the projection moved during the send, yet the provider is still
      // busy: project its live turn so the pending start clears only once the turn is visible.
      const thread = yield* resolveThread(input.threadId);
      const visible = thread
        ? buildThreadReconciliationCommand({ thread, liveSession, occurredAt: input.createdAt })
        : null;
      if (visible?.type === "thread.session.set" && visible.session.activeTurnId !== null) {
        yield* setThreadSession({
          threadId: input.threadId,
          session: visible.session,
          createdAt: input.createdAt,
          expectedSessionEpoch: thread?.session?.sessionEpoch ?? 0,
        });
      }
    }
    // After any running stamp: an idle provider's acceptance clears the pending-start gate and
    // triggers a queue flush; a busy one leaves the gate to the now-visible running turn.
    yield* recordSubmittedUserTurn(services, {
      threadId: input.threadId,
      ...(input.requestMessageId ? { requestMessageId: input.requestMessageId } : {}),
      turnId: turn.turnId,
      sessionEpoch: sessionBeforeTurn?.sessionEpoch ?? 0,
      createdAt: input.createdAt,
      providerIdle,
    });
  });
