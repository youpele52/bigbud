import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import { publishHtmlRender } from "../../orchestration-tools/HtmlRenderTool.ts";
import { Effect, Option } from "effect";
import type { FileSystem, Path } from "effect";

import type { BrowserManagerShape } from "../../browser/Services/BrowserManager.ts";
import {
  setVisibleBrowserControl,
  type VisibleBrowserControlShape,
} from "../../browser/Services/VisibleBrowserControl.ts";
import type { ComputerUseShape } from "../../computer-use/Services/ComputerUse.ts";
import type { ComputerUseActivityShape } from "../../computer-use/Services/ComputerUseActivity.ts";
import { computerUseViaOrchestration } from "../../orchestration-tools/ThreadComputerUseTools.ts";
import { computerUseV2ViaOrchestration } from "../../orchestration-tools/ThreadComputerUseTools.v2.ts";
import {
  archiveThreadViaOrchestration as archiveThreadViaThreadTools,
  getThreadStatusViaOrchestration as getThreadStatusViaThreadTools,
  listPinnedThreadsViaOrchestration as listPinnedThreadsViaThreadTools,
  setThreadPinnedViaOrchestration as setThreadPinnedViaThreadTools,
} from "../../orchestration-tools/ThreadOrchestrationTools.ts";
import { createThreadViaOrchestration } from "../../orchestration-tools/ThreadOrchestrationTools.createThread.ts";
import { listAvailableModelsViaOrchestration } from "../../orchestration-tools/ThreadOrchestrationTools.listAvailableModels.ts";
import { setElevatorSummaryViaOrchestration } from "../../orchestration-tools/ThreadOrchestrationTools.summary.ts";
import { renameThreadViaOrchestration } from "../../orchestration-tools/ThreadOrchestrationTools.rename.ts";
import { listThreadsViaOrchestration } from "../../orchestration-tools/ThreadOrchestrationTools.listThreads.ts";
import { sendThreadMessageViaOrchestration } from "../../orchestration-tools/ThreadOrchestrationTools.sendMessage.ts";
import { makeAgentWorkspaceTool } from "../../orchestration-tools/AgentWorkspaceTools.ts";
import { remoteAgentToolViaOrchestration } from "../../orchestration-tools/ThreadRemoteAgentTools.ts";
import { peerToolViaOrchestration } from "../../orchestration-tools/ThreadPeerTools.ts";
import { ThreadAssignmentGate } from "../../orchestration-tools/ThreadAssignmentGate.ts";
import { makeServerAssignmentPolicy } from "../../orchestration-tools/ThreadAssignmentGate.policy.ts";
import {
  getSystemResources,
  configureSystemResourceRules,
} from "../../orchestration-tools/ThreadSystemResourcesTool.ts";
import {
  getThreadToolModelSources,
  setThreadOrchestrationToolDispatcher,
} from "../../orchestration-tools/ThreadOrchestrationToolDispatcher.ts";
import type { ProjectionKanbanRepositoryShape } from "../../persistence/Services/ProjectionKanban.ts";
import type { ProjectionNoteRepositoryShape } from "../../persistence/Services/ProjectionNotes.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import type { ProjectionThreadWatchRepositoryShape } from "../../persistence/Services/ProjectionThreadWatches.ts";
import type { ThreadDelegationRepositoryShape } from "../../persistence/Services/ThreadDelegations.ts";
import type { ServerConfigShape } from "../../startup/config.ts";
import type { ServerSettingsShape } from "../../ws/serverSettings.ts";
import type { ProjectionCatalogQueryShape } from "../Services/ProjectionCatalogQuery.ts";
import type { OrchestrationEngineShape } from "../Services/OrchestrationEngine.ts";
import { executeBrowserAction } from "./OrchestrationEngine.browser.ts";
import {
  moveThreadViaOrchestration,
  snoozeThreadViaOrchestration,
} from "../../orchestration-tools/ThreadOrchestrationTools.organization.ts";
import { ThreadCoordinationGrants } from "../../orchestration-tools/Services/ThreadCoordinationGrants.ts";
import type { ThreadCoordinationDeps } from "../../orchestration-tools/ThreadCoordinationConfirmation.ts";

/**
 * Installs the process-wide tool dispatcher. It yields the event store (proof reads) and the
 * optional single shared `ThreadCoordinationGrants` itself, so the engine layer needs no edit;
 * without grants every cross-project write is refused (fail closed).
 */
export const installOrchestrationEngineToolDispatchers = Effect.fn(
  "installOrchestrationEngineToolDispatchers",
)(function* (input: {
  readonly browser: BrowserManagerShape;
  readonly computerUse: ComputerUseShape;
  readonly computerUseActivity: Option.Option<ComputerUseActivityShape>;
  readonly engine: OrchestrationEngineShape;
  readonly fileSystem: FileSystem.FileSystem;
  readonly kanban: Option.Option<ProjectionKanbanRepositoryShape>;
  readonly notes: Option.Option<ProjectionNoteRepositoryShape>;
  readonly path: Path.Path;
  readonly projectionCatalogQuery: Option.Option<ProjectionCatalogQueryShape>;
  readonly serverConfig: ServerConfigShape;
  readonly serverSettingsService: ServerSettingsShape;
  readonly threadDelegationRepository: ThreadDelegationRepositoryShape;
  readonly threadWatchRepository: ProjectionThreadWatchRepositoryShape;
  readonly visibleBrowser: VisibleBrowserControlShape;
}) {
  const eventStore = yield* OrchestrationEventStore;
  const grants = yield* Effect.serviceOption(ThreadCoordinationGrants);
  const coordination: ThreadCoordinationDeps = {
    grants: Option.getOrUndefined(grants),
    eventStore,
  };
  // Provider SDKs execute these callbacks in fresh fibers without the engine's services.
  if (Option.isNone(input.notes) || Option.isNone(input.kanban)) {
    yield* Effect.logWarning(
      "Note or kanban store unavailable to the orchestration engine; workspace tools disabled.",
    );
  }
  const assignmentPolicy = yield* makeServerAssignmentPolicy;
  const gated = Effect.provideService(ThreadAssignmentGate, assignmentPolicy);
  setThreadOrchestrationToolDispatcher({
    assignmentPolicy,
    renderHtml: (request) => publishHtmlRender({ engine: input.engine, ...request }),
    getSystemResources,
    configureSystemResourceRules,
    remoteAgent: remoteAgentToolViaOrchestration,
    peer: (request) => peerToolViaOrchestration(request).pipe(gated),
    ...(Option.isSome(input.notes) && Option.isSome(input.kanban)
      ? {
          workspace: makeAgentWorkspaceTool({
            engine: input.engine,
            notes: input.notes.value,
            kanban: input.kanban.value,
          }),
        }
      : {}),
    setElevatorSummary: (request) =>
      setElevatorSummaryViaOrchestration({ ...request, orchestrationEngine: input.engine }),
    rename: (request) =>
      renameThreadViaOrchestration({
        orchestrationEngine: input.engine,
        threadDelegationRepository: input.threadDelegationRepository,
        ...request,
        // Server-owned; placed after the request so no request field can replace it.
        coordination,
      }),
    move: (request) =>
      moveThreadViaOrchestration({
        orchestrationEngine: input.engine,
        threadDelegationRepository: input.threadDelegationRepository,
        ...request,
        // Server-owned; placed after the request so no request field can replace it.
        coordination,
      }),
    snooze: (request) =>
      snoozeThreadViaOrchestration({
        orchestrationEngine: input.engine,
        threadDelegationRepository: input.threadDelegationRepository,
        ...request,
        // Server-owned; placed after the request so no request field can replace it.
        coordination,
      }),
    archive: (request) =>
      archiveThreadViaThreadTools({
        orchestrationEngine: input.engine,
        threadId: request.threadId,
      }),
    getStatus: (request) =>
      getThreadStatusViaThreadTools({
        orchestrationEngine: input.engine,
        threadDelegationRepository:
          request.threadDelegationRepository ?? input.threadDelegationRepository,
        callerThreadId: request.callerThreadId,
        threadId: request.threadId,
      }),
    listPinned: (request) =>
      listPinnedThreadsViaThreadTools({
        orchestrationEngine: input.engine,
        callerThreadId: request.callerThreadId,
      }),
    ...(Option.isSome(input.projectionCatalogQuery)
      ? (() => {
          const projectionCatalogQuery = input.projectionCatalogQuery.value;
          return {
            listThreads: (request) =>
              listThreadsViaOrchestration({
                projectionCatalogQuery,
                ...request,
              }),
          };
        })()
      : {}),
    setPinned: (request) =>
      setThreadPinnedViaThreadTools({
        orchestrationEngine: input.engine,
        callerThreadId: request.callerThreadId,
        threadId: request.threadId,
        pinned: request.pinned,
      }),
    sendMessage: (request) =>
      sendThreadMessageViaOrchestration({
        orchestrationEngine: input.engine,
        threadDelegationRepository: input.threadDelegationRepository,
        ...request,
        // Server-owned; placed after the request so no request field can replace it.
        coordination,
      }).pipe(gated),
    computerUse: (request) =>
      Effect.gen(function* () {
        const settings = yield* input.serverSettingsService.getSettings.pipe(
          Effect.catch(() => Effect.succeed(DEFAULT_SERVER_SETTINGS)),
        );
        return yield* computerUseViaOrchestration({
          attachmentsDir: input.serverConfig.attachmentsDir,
          computerUse: input.computerUse,
          computerUseEnabled: settings.computerUseEnabled,
          fileSystem: input.fileSystem,
          orchestrationEngine: input.engine,
          path: input.path,
          serverMode: input.serverConfig.mode,
          threadId: request.threadId,
          action: request.action,
          checkInIntervalMs: settings.computerUseCheckInIntervalMs,
          actionTimeoutMs: settings.computerUseActionTimeoutMs,
          ...(Option.isSome(input.computerUseActivity)
            ? { activity: input.computerUseActivity.value }
            : {}),
        });
      }),
    // No supervised port is connected yet (owner transport pending), so v2
    // desktop requests fail closed with `control_unavailable`.
    computerUseV2: (request) =>
      Effect.gen(function* () {
        const settings = yield* input.serverSettingsService.getSettings.pipe(
          Effect.catch(() => Effect.succeed(DEFAULT_SERVER_SETTINGS)),
        );
        return yield* computerUseV2ViaOrchestration({
          orchestrationEngine: input.engine,
          computerUseEnabled: settings.computerUseEnabled,
          serverMode: input.serverConfig.mode,
          threadId: request.threadId,
          request: request.request,
          checkInIntervalMs: settings.computerUseCheckInIntervalMs,
          actionTimeoutMs: settings.computerUseActionTimeoutMs,
        });
      }),
    browser: (request) =>
      executeBrowserAction({
        browser: input.browser,
        engine: input.engine,
        threadId: request.threadId,
        action: request.action,
        visibleBrowser: input.visibleBrowser,
      }),
    createThread: (request) =>
      createThreadViaOrchestration({
        orchestrationEngine: input.engine,
        threadDelegationRepository: input.threadDelegationRepository,
        projectionThreadWatchRepository: input.threadWatchRepository,
        coordination,
        callerThreadId: request.callerThreadId,
        sourceMessageId: request.sourceMessageId,
        invocationId: request.invocationId,
        title: request.title,
        task: request.task,
        ...(request.projectId !== undefined ? { projectId: request.projectId } : {}),
        watchForCompletion: request.watchForCompletion,
        ...(request.modelSelection !== undefined
          ? { modelSelection: request.modelSelection, modelSources: getThreadToolModelSources() }
          : {}),
      }).pipe(gated),
    listAvailableModels: (request) =>
      listAvailableModelsViaOrchestration({
        orchestrationEngine: input.engine,
        callerThreadId: request.callerThreadId,
        limit: request.limit,
        modelSources: getThreadToolModelSources(),
      }),
  });
  setVisibleBrowserControl(input.visibleBrowser);
  return yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      setThreadOrchestrationToolDispatcher(null);
      setVisibleBrowserControl(null);
      yield* input.computerUse.dispose;
    }),
  );
});
