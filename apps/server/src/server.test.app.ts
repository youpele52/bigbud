import { DEFAULT_SERVER_SETTINGS, type OrchestrationReadModel } from "@bigbud/contracts";
import { Effect, Layer, Option, Stream } from "effect";
import { HttpRouter } from "effect/http";

import { CheckpointDiffQuery } from "./checkpointing/Services/CheckpointDiffQuery.ts";
import {
  CommandGateway,
  type CommandGatewayShape,
} from "./command-gateway/Services/CommandGateway.ts";
import { GitCore } from "./git/Services/GitCore.ts";
import { GitManager } from "./git/Services/GitManager.ts";
import { GitStatusBroadcaster } from "./git/Services/GitStatusBroadcaster.ts";
import { Keybindings } from "./keybindings/keybindings.ts";
import { MobileRemoteControl } from "./mobile/Services/MobileRemoteControl.ts";
import { BrowserTraceCollector } from "./observability/Services/BrowserTraceCollector.ts";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine.ts";
import { OrchestrationBootstrapRecipeRepository } from "./persistence/Services/OrchestrationBootstrapRecipes.ts";
import { ProjectionKanbanRepository } from "./persistence/Services/ProjectionKanban.ts";
import { ProjectionNoteRepository } from "./persistence/Services/ProjectionNotes.ts";
import { ProjectSetupScriptRunner } from "./project/Services/ProjectSetupScriptRunner.ts";
import { DiscoveryRegistry } from "./provider/Services/DiscoveryRegistry.ts";
import { ProviderRegistry } from "./provider/Services/ProviderRegistry.ts";
import { ProviderService } from "./provider/Services/ProviderService.ts";
import { DesktopSupervisorDeliveryTestLive } from "./desktop-supervisor/desktopSupervisorDelivery.testLayer.ts";
import { ConnectionDiagnosticsLive } from "./connection-diagnostics/Layers/ConnectionDiagnostics.ts";
import { makeRoutesLayer } from "./server.ts";
import { ThreadShellRunner } from "./shell/Services/ThreadShellRunner.ts";
import { TransferManagerTestLayer } from "./transfer/TransferManager.testLayer.ts";
import { ServerConfig } from "./startup/config.ts";
import { ServerLifecycleEvents } from "./startup/serverLifecycleEvents.ts";
import { ServerRuntimeStartup } from "./startup/serverRuntimeStartup.ts";
import { TerminalManager } from "./terminal/Services/Manager.ts";
import { Open } from "./utils/open.ts";
import { buildTestServerConfig } from "./server.test.app.config.ts";
import {
  workspaceAndProjectServicesLayer,
  makeDefaultOrchestrationReadModel,
  defaultThreadId,
} from "./server.test.fixtures.ts";
import { ServerSettingsService } from "./ws/serverSettings.ts";
import { ThreadToolsActivationLive } from "./provider/Layers/OpencodeV2/ThreadToolsActivation.ts";
import { MomentsPoolLive } from "./moments/Layers/MomentsPool.ts";
import { BootstrapCommandLockLive } from "./ws/wsBootstrap.lock.ts";
import { ComputerUseActivityLive } from "./computer-use/Layers/ComputerUseActivity.ts";
import { RemoteWorkspaceRuntime } from "./workspace-runtime/Services/WorkspaceRuntime.ts";
import type { BuildAppUnderTestOptions } from "./server.test.app.types.ts";
import { makeProjectionTestLayer } from "./server.test.app.projections.ts";

export const buildAppUnderTest = (options?: BuildAppUnderTestOptions) =>
  Effect.gen(function* () {
    const config = yield* buildTestServerConfig(options);
    const layerConfig = Layer.succeed(ServerConfig, config);
    const remoteWorkspaceRuntimeLayer = options?.layers?.remoteWorkspaceRuntime
      ? Layer.succeed(RemoteWorkspaceRuntime, options.layers.remoteWorkspaceRuntime)
      : Layer.empty;

    const appLayer = HttpRouter.serve(options?.routes ?? makeRoutesLayer, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(
      Layer.provide(
        Layer.mock(Keybindings)({
          streamChanges: Stream.empty,
          openChanges: Effect.succeed(Stream.empty),
          ...options?.layers?.keybindings,
        }),
      ),
      Layer.provide(
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([]),
          refresh: () => Effect.succeed([]),
          streamChanges: Stream.empty,
          openChanges: Effect.succeed(
            options?.layers?.providerRegistry?.streamChanges ?? Stream.empty,
          ),
          ...options?.layers?.providerRegistry,
        }),
      ),
      Layer.provide(
        Layer.mock(ProviderService)({
          startSession: () => Effect.die("not implemented"),
          startSessionFresh: () => Effect.die("not implemented"),
          sendTurn: () => Effect.die("not implemented"),
          interruptTurn: () => Effect.die("not implemented"),
          respondToRequest: () => Effect.die("not implemented"),
          respondToUserInput: () => Effect.die("not implemented"),
          stopSession: () => Effect.die("not implemented"),
          listSessions: () => Effect.succeed([]),
          getCapabilities: () => Effect.die("not implemented"),
          rollbackConversation: () => Effect.die("not implemented"),
          streamEvents: Stream.empty,
          ...options?.layers?.providerService,
        }),
      ),
      Layer.provide(
        Layer.mock(DiscoveryRegistry)({
          getCatalog: Effect.succeed({ agents: [], skills: [] }),
          refresh: () => Effect.succeed({ agents: [], skills: [] }),
          streamChanges: Stream.empty,
          ...options?.layers?.discoveryRegistry,
        }),
      ),
      Layer.provide(
        Layer.mergeAll(ThreadToolsActivationLive, MomentsPoolLive).pipe(
          Layer.provideMerge(
            Layer.mock(ServerSettingsService)({
              start: Effect.void,
              ready: Effect.void,
              getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
              updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
              streamChanges: Stream.empty,
              ...options?.layers?.serverSettings,
            }),
          ),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(MobileRemoteControl)({
            createPairing: () => Effect.die("not implemented"),
            getPairingStatus: () => Effect.succeed(null),
            exchangePairing: () => Effect.die("not implemented"),
            listSessions: Effect.succeed([]),
            revokeSession: () => Effect.void,
            validateSessionToken: () => Effect.succeed(null),
            // Sessions in seam tests never end on their own.
            watchSessionEnd: () => Effect.never,
            ...options?.layers?.mobileRemoteControl,
          }),
          Layer.succeed(CommandGateway, {
            dispatchNormalized: () => Effect.succeed({ sequence: 0 }),
            ...options?.layers?.commandGateway,
          } satisfies CommandGatewayShape),
          Layer.succeed(
            OrchestrationBootstrapRecipeRepository,
            options?.layers?.orchestrationBootstrapRecipes ?? {
              claimOrInspect: (recipe) => Effect.succeed({ status: "claimed", recipe }),
              getByParentCommandId: () => Effect.succeed(Option.none()),
            },
          ),
          DesktopSupervisorDeliveryTestLive,
          ConnectionDiagnosticsLive,
          BootstrapCommandLockLive,
        ),
      ),
      Layer.provide(
        Layer.mergeAll(Layer.mock(Open)({ ...options?.layers?.open }), ComputerUseActivityLive),
      ),
      Layer.provide(Layer.mock(GitCore)({ ...options?.layers?.gitCore })),
      Layer.provide(
        Layer.mock(GitManager)({
          invalidateStatus: () => Effect.void,
          ...options?.layers?.gitManager,
        }),
      ),
      Layer.provide(
        Layer.mock(GitStatusBroadcaster)({
          subscribe: () => Effect.succeed(Stream.empty),
          refreshLocalStatus: () =>
            Effect.succeed({
              isRepo: true,
              hasOriginRemote: false,
              isDefaultBranch: true,
              branch: "main",
              hasWorkingTreeChanges: false,
              workingTree: { files: [], insertions: 0, deletions: 0 },
            }),
          invalidateLocal: () => Effect.void,
          invalidateRemote: () => Effect.void,
        }),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectionKanbanRepository)({
            list: () => Effect.succeed([]),
            getById: () => Effect.succeed(Option.none()),
            create: (input) =>
              Effect.succeed({
                cardId: "mock-card-id" as never,
                projectId: input.projectId,
                title: input.title,
                status: input.status,
                absolutePath: "/mock/kanban/global/mock.md",
                content: input.content,
                createdAt: input.createdAt,
                updatedAt: input.updatedAt,
              }),
            update: (input) =>
              Effect.succeed({
                cardId: input.cardId,
                projectId: null,
                title: input.title,
                status: "backlog" as const,
                absolutePath: "/mock/kanban/global/mock.md",
                content: input.content,
                createdAt: input.updatedAt,
                updatedAt: input.updatedAt,
              }),
            move: (input) =>
              Effect.succeed({
                cardId: input.cardId,
                projectId: null,
                title: "Mock card",
                status: input.status,
                absolutePath: "/mock/kanban/global/mock.md",
                content: "# Mock card\n",
                createdAt: input.updatedAt,
                updatedAt: input.updatedAt,
              }),
            reorderWithinStatus: (input) =>
              Effect.succeed({
                cardId: input.cardId,
                projectId: null,
                title: "Mock card",
                status: input.status,
                absolutePath: "/mock/kanban/global/mock.md",
                content: "# Mock card\n",
                createdAt: input.updatedAt,
                updatedAt: input.updatedAt,
              }),
            deleteById: () => Effect.void,
          }),
          Layer.mock(ProjectionNoteRepository)({
            list: () => Effect.succeed([]),
            getById: () => Effect.succeed(Option.none()),
            create: (input) =>
              Effect.succeed({
                noteId: "mock-note-id" as never,
                projectId: input.projectId,
                title: input.title,
                absolutePath: "/mock/notes/global/mock.md",
                content: input.content,
                createdAt: input.createdAt,
                updatedAt: input.updatedAt,
              }),
            update: (input) =>
              Effect.succeed({
                noteId: input.noteId,
                projectId: null,
                title: input.title,
                absolutePath: "/mock/notes/global/mock.md",
                content: input.content,
                createdAt: input.updatedAt,
                updatedAt: input.updatedAt,
              }),
            deleteById: () => Effect.void,
          }),
          Layer.mock(ProjectSetupScriptRunner)({
            runForThread: () => Effect.succeed({ status: "no-script" as const }),
            ...options?.layers?.projectSetupScriptRunner,
          }),
        ),
      ),
      Layer.provide(
        Layer.mock(ThreadShellRunner)({
          run: ({ command, cwd }) =>
            Effect.succeed({
              output: command.trim() === "pwd" ? cwd : "",
              exitCode: 0,
            }),
          closeThread: () => Effect.void,
          ...options?.layers?.threadShellRunner,
        }),
      ),
      Layer.provide(Layer.mock(TerminalManager)({ ...options?.layers?.terminalManager })),
      Layer.provide(
        Layer.mock(OrchestrationEngineService)({
          getReadModel: () => Effect.succeed(makeDefaultOrchestrationReadModel()),
          // By-id reads resolve against whichever read model the test supplies.
          getThread: (threadId) =>
            Effect.map(
              Effect.suspend(
                (): Effect.Effect<OrchestrationReadModel> =>
                  options?.layers?.orchestrationEngine?.getReadModel?.() ??
                  Effect.succeed(makeDefaultOrchestrationReadModel()),
              ),
              (model) => model.threads.find((thread) => thread.id === threadId),
            ),
          readEvents: () => Stream.empty,
          dispatch: () => Effect.succeed({ sequence: 0 }),
          streamDomainEvents: Stream.empty,
          ...options?.layers?.orchestrationEngine,
        }),
      ),
      Layer.provide(makeProjectionTestLayer(options)),
      Layer.provide(
        Layer.mock(CheckpointDiffQuery)({
          getTurnDiff: () =>
            Effect.succeed({
              threadId: defaultThreadId,
              fromTurnCount: 0,
              toTurnCount: 0,
              diff: "",
            }),
          getFullThreadDiff: () =>
            Effect.succeed({
              threadId: defaultThreadId,
              fromTurnCount: 0,
              toTurnCount: 0,
              diff: "",
            }),
          ...options?.layers?.checkpointDiffQuery,
        }),
      ),
      Layer.provide(
        Layer.mock(ServerLifecycleEvents)({
          publish: (event) => Effect.succeed({ ...(event as any), sequence: 1 }),
          snapshot: Effect.succeed({ sequence: 0, events: [] }),
          stream: Stream.empty,
          ...options?.layers?.serverLifecycleEvents,
        }),
      ),
      Layer.provide(
        Layer.mock(ServerRuntimeStartup)({
          awaitCommandReady: Effect.void,
          markHttpListening: Effect.void,
          enqueueCommand: (effect) => effect,
          ...options?.layers?.serverRuntimeStartup,
        }),
      ),
      Layer.provide(
        Layer.mock(BrowserTraceCollector)({
          record: () => Effect.void,
        }),
      ),
      (layer) =>
        layer.pipe(
          Layer.provide(workspaceAndProjectServicesLayer),
          Layer.provide(remoteWorkspaceRuntimeLayer),
          Layer.provide(TransferManagerTestLayer),
          Layer.provide(layerConfig),
        ),
    );

    yield* Layer.build(appLayer);
    return config;
  });
