import { Effect, FileSystem, Option, Layer } from "effect";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import * as SqlClient from "effect/sql/SqlClient";
import { GitCommandError } from "@bigbud/contracts";
import { ServerThreadRetentionError } from "@bigbud/contracts/server/threadRetention.ts";

import { CheckpointDiffQuery } from "../checkpointing/Services/CheckpointDiffQuery";
import { ServerConfig } from "../startup/config";
import { GitCore } from "../git/Services/GitCore";
import { GitManager } from "../git/Services/GitManager";
import { GitStatusBroadcaster } from "../git/Services/GitStatusBroadcaster";
import { makeRemoteGitStatusInvalidation } from "../git/Layers/RemoteGitStatusInvalidation.ts";
import { makeGitStatusRead, makeGitStatusRefresh } from "../git/gitStatusRefresh.ts";
import { Keybindings } from "../keybindings/keybindings";
import { Open, resolveAvailableEditors, resolveAvailableTerminals } from "../utils/open";
import { normalizeDispatchCommand } from "../orchestration/Normalizer";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery";
import { ProjectionCatalogQuery } from "../orchestration/Services/ProjectionCatalogQuery";
import { ProjectionOperationalStateQuery } from "../orchestration/Services/ProjectionOperationalStateQuery.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import { CliProxyLifecycle } from "../provider/Services/CliProxy/Lifecycle.ts";
import {
  activateCliProxyRuntime,
  CliProxyActivationFailure,
} from "../provider/Layers/CliProxy/RuntimeConfig.ts";
import { cliProxyDiagnostic } from "../provider/Layers/CliProxy/Diagnostic.ts";
import { DiscoveryRegistry } from "../provider/Services/DiscoveryRegistry";
import { ThreadShellRunner } from "../shell/Services/ThreadShellRunner";
import { ServerLifecycleEvents } from "../startup/serverLifecycleEvents";
import { ServerRuntimeStartup } from "../startup/serverRuntimeStartup";
import {
  gateServerRuntimeStartup,
  RuntimeMaintenanceGate,
} from "../command-admission/RuntimeMaintenanceGate.ts";
import { ServerSettingsService } from "./serverSettings";
import { TerminalManager } from "../terminal/Services/Manager";
import { serverWorkspaceCapabilities } from "./wsServerCapabilities.ts";
import { TerminalActivity } from "../terminal/Services/TerminalActivity.ts";
import { toDispatchCommandError } from "./wsDispatchCommandError.ts";
import { WorkspaceEntries } from "../workspace/Services/WorkspaceEntries";
import { WorkspaceFileSystem } from "../workspace/Services/WorkspaceFileSystem";
import { WorkspaceRuntime } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { RemoteAgentShellRunner } from "../remote-agent/remoteAgentShell.ts";
import {
  isRemoteAgentConfigured,
  RemoteAgentHealthService,
  RemoteAgentInstallerService,
} from "../remote-agent/remoteAgentServerLayer.ts";
import { RemoteAgentRestartService } from "../remote-agent/remoteAgentRestart.ts";
import { RemoteAgentTransferProxy } from "../remote-agent/remoteAgentTransferProxy.ts";
import { RemoteAgentInstallOperationsService } from "../remote-agent/remoteAgentInstall.operation.live.ts";
import { ProjectSetupScriptRunner } from "../project/Services/ProjectSetupScriptRunner";
import { makeBootstrapWorktreeIdentityResolver } from "./wsBootstrap.identity.ts";
import type { BootstrapCommandLock } from "./wsBootstrap.lock.ts";
import { resolveTextGenByProbeStatus } from "./wsSettingsResolver";
import { makeDispatchShellCommand } from "./wsShellDispatch";
import { formatRemoteExecutionTargetDetail, isLocalExecutionTarget } from "../executionTargets";
import { ProjectionNoteRepository } from "../persistence/Services/ProjectionNotes";
import { ProjectionKanbanRepository } from "../persistence/Services/ProjectionKanban.ts";
import { AutomationScheduleRepository } from "../persistence/Services/AutomationScheduleRepository.ts";
import { ProjectionThreadRepository } from "../persistence/Services/ProjectionThreads.ts";
import { ProjectionProjectRepository } from "../persistence/Services/ProjectionProjects.ts";
import { OrchestrationBootstrapRecipeRepository } from "../persistence/Services/OrchestrationBootstrapRecipes.ts";
import { SchedulerReactor } from "../orchestration/Services/SchedulerReactor.ts";
import { MobileRemoteControl } from "../mobile/Services/MobileRemoteControl.ts";
import { makeServerHandoffJobs } from "./wsHandoffJobs.ts";
import { ThreadRetention } from "../retention/Services/ThreadRetention.ts";
import { makeCoalescedPromiseEffect } from "./wsRpcContext.helpers";
import { observeConfigStage, validateServerConfig } from "./wsConfigDiagnostics";
import { DesktopSupervisorDelivery } from "../desktop-supervisor/desktopSupervisorDelivery.ts";
import { ConnectionDiagnostics } from "../connection-diagnostics/Services/ConnectionDiagnostics.ts";
import { EventLogMaintenance } from "../persistence/Services/EventLogMaintenance.ts";
import { ThreadBranchCopy } from "../orchestration/Services/ThreadBranchCopy.ts";
import { CommandGateway } from "../command-gateway/Services/CommandGateway.ts";
import { makeWsRpcCommandDispatch } from "./wsRpcContext.commandDispatch.ts";
import { validateNextTurnWorkspaceSubmission } from "./wsRpcContext.commandDispatch.workspace.ts";
import { makeV2ThreadToolsSetup } from "../provider/Layers/OpencodeV2/ThreadToolsSetup.ts";
import { ProviderSessionRuntimeRepositoryLive } from "../persistence/Layers/ProviderSessionRuntime.ts";
import { ProviderTurnAdmissionsLive } from "../persistence/Layers/ProviderTurnAdmissions.ts";
import { OpencodeV2SharedBindingsLive } from "../persistence/Layers/OpencodeV2SharedBindings.ts";
import {
  RemoteAgentUpdateCoordinator,
  type RemoteAgentUpdateCoordinatorShape,
} from "../remote-agent/remoteAgentUpdate.coordinator.ts";

export { makeCoalescedPromiseEffect } from "./wsRpcContext.helpers";

export const makeWsRpcContext = (
  withBootstrapCommandLock: BootstrapCommandLock,
  monitorInstanceId: string = randomUUID(),
) =>
  Effect.gen(function* () {
    const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
    const projectionCatalogQuery = yield* ProjectionCatalogQuery;
    const projectionOperationalStateQuery = yield* Effect.serviceOption(
      ProjectionOperationalStateQuery,
    );
    const orchestrationEngine = yield* OrchestrationEngineService;
    const commandGateway = yield* CommandGateway;
    const checkpointDiffQuery = yield* CheckpointDiffQuery;
    const keybindings = yield* Keybindings;
    const open = yield* Open;
    const gitManager = yield* GitManager;
    const git = yield* GitCore;
    const gitStatusBroadcaster = yield* GitStatusBroadcaster;
    const remoteGitStatusInvalidation = yield* makeRemoteGitStatusInvalidation;
    const terminalManager = yield* TerminalManager;
    const terminalActivity = yield* Effect.serviceOption(TerminalActivity);
    const providerService = yield* ProviderService;
    const providerRegistry = yield* ProviderRegistry;
    const discoveryRegistry = yield* DiscoveryRegistry;
    const threadShellRunner = yield* ThreadShellRunner;
    const remoteAgentShellRunner = yield* Effect.serviceOption(RemoteAgentShellRunner);
    const remoteAgentHealth = yield* Effect.serviceOption(RemoteAgentHealthService);
    const remoteAgentInstaller = yield* Effect.serviceOption(RemoteAgentInstallerService);
    const remoteAgentInstallOperations = yield* Effect.serviceOption(
      RemoteAgentInstallOperationsService,
    );
    const remoteAgentRestart = yield* Effect.serviceOption(RemoteAgentRestartService);
    const remoteAgentTransferProxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
    const remoteAgentUpdateCoordinator = yield* Effect.serviceOption(RemoteAgentUpdateCoordinator);
    const config = yield* ServerConfig;
    const lifecycleEvents = yield* ServerLifecycleEvents;
    const serverSettings = yield* ServerSettingsService;
    const cliProxyLifecycleOption = yield* Effect.serviceOption(CliProxyLifecycle);
    // Remote runtime updates close public admission here (M3 WP-4D); absent elsewhere.
    const startup = gateServerRuntimeStartup(
      yield* ServerRuntimeStartup,
      yield* Effect.serviceOption(RuntimeMaintenanceGate),
    );
    const workspaceEntries = yield* WorkspaceEntries;
    const workspaceFileSystem = yield* WorkspaceFileSystem;
    const workspaceRuntime = yield* WorkspaceRuntime;
    const projectSetupScriptRunner = yield* ProjectSetupScriptRunner;
    const projectionNotes = yield* ProjectionNoteRepository;
    const projectionKanban = yield* ProjectionKanbanRepository;
    const projectionThreadRepository = yield* ProjectionThreadRepository;
    const projectionProjectRepository = yield* Effect.serviceOption(ProjectionProjectRepository);
    const bootstrapRecipes = yield* OrchestrationBootstrapRecipeRepository;
    const automationScheduleRepository = yield* AutomationScheduleRepository;
    const schedulerReactor = yield* SchedulerReactor;
    const mobileRemoteControl = yield* MobileRemoteControl;
    const desktopSupervisorDelivery = yield* DesktopSupervisorDelivery;
    const connectionDiagnostics = yield* ConnectionDiagnostics;
    const eventLogMaintenance = yield* Effect.serviceOption(EventLogMaintenance);
    const threadBranchCopy = yield* Effect.serviceOption(ThreadBranchCopy);
    const fileSystem = yield* FileSystem.FileSystem;
    const resolveBootstrapWorktreeIdentity = yield* makeBootstrapWorktreeIdentityResolver;
    const handoffJobs = yield* makeServerHandoffJobs;
    const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
    const v2ThreadToolsSetup = yield* Option.isSome(sql)
      ? makeV2ThreadToolsSetup().pipe(
          Effect.provide(
            Layer.mergeAll(
              ProviderSessionRuntimeRepositoryLive,
              ProviderTurnAdmissionsLive,
              OpencodeV2SharedBindingsLive,
            ).pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, sql.value))),
          ),
        )
      : makeV2ThreadToolsSetup();
    const threadRetentionOption = yield* Effect.serviceOption(ThreadRetention);
    const retentionUnavailable = () =>
      Effect.fail(
        new ServerThreadRetentionError({
          code: "disabled",
          message: "Thread retention is unavailable in this server runtime.",
        }),
      );
    const threadRetention = Option.getOrElse(threadRetentionOption, () => ({
      preview: retentionUnavailable,
      enqueue: retentionUnavailable,
      getRun: retentionUnavailable,
      listRecentRuns: retentionUnavailable,
      setPolicy: retentionUnavailable,
      runScheduledOnce: retentionUnavailable(),
      start: Effect.void,
    }));

    const refreshGitStatus = makeGitStatusRefresh({
      gitManager,
      gitStatusBroadcaster,
      remoteGitStatusInvalidation,
    });

    const gitStatus = makeGitStatusRead({ gitManager, git });

    const commandDispatch = makeWsRpcCommandDispatch({
      orchestrationEngine,
      commandGateway,
      startup,
      git,
      projectSetupScriptRunner,
      refreshGitStatus,
      withBootstrapCommandLock,
      validateNextTurnWorkspace: (command) =>
        validateNextTurnWorkspaceSubmission({
          command,
          engine: orchestrationEngine,
          git,
        }),
      resolveBootstrapWorktreeIdentity,
      bootstrapRecipes,
    });

    const assertLocalGitExecutionTarget = (
      cwd: string,
      executionTargetId: string | null | undefined,
      operation: string,
    ) =>
      isLocalExecutionTarget(executionTargetId)
        ? Effect.void
        : Effect.fail(
            new GitCommandError({
              operation,
              command: "execution-target",
              cwd,
              detail: formatRemoteExecutionTargetDetail({
                executionTargetId,
                surface: "Git execution",
              }),
            }),
          );

    const dispatchShellCommand = makeDispatchShellCommand({
      enqueueCommand: (effect) => startup.enqueueCommand(effect),
      dispatchInitialShellCommand: commandDispatch.dispatchInitialShellCommand,
      orchestrationEngine,
      serverSettings,
      threadShellRunner,
      ...(Option.isSome(remoteAgentShellRunner)
        ? { remoteThreadShellRunner: remoteAgentShellRunner.value.resolve }
        : {}),
      serverCommandId: commandDispatch.serverCommandId,
      toDispatchCommandError,
    });

    const activateCliProxy = makeCoalescedPromiseEffect(() =>
      Effect.gen(function* () {
        let diagnostic;
        const settings = yield* serverSettings.getSettings.pipe(Effect.result);
        if (settings._tag === "Failure") {
          diagnostic = cliProxyDiagnostic("activation-unavailable");
        } else if (Option.isNone(cliProxyLifecycleOption)) {
          diagnostic = cliProxyDiagnostic("activation-unavailable");
        } else {
          const activation = yield* Effect.tryPromise({
            try: () =>
              activateCliProxyRuntime({
                settings: settings.success,
                lifecycle: cliProxyLifecycleOption.value,
              }),
            catch: (cause): CliProxyActivationFailure | undefined =>
              cause instanceof CliProxyActivationFailure ? cause : undefined,
          }).pipe(Effect.result);
          if (activation._tag === "Failure") {
            diagnostic =
              activation.failure instanceof CliProxyActivationFailure
                ? activation.failure.diagnostic
                : cliProxyDiagnostic("activation-unavailable");
          }
        }

        const refreshed = yield* providerRegistry.refresh("cliProxy").pipe(Effect.result);
        const providers =
          refreshed._tag === "Success"
            ? refreshed.success
            : yield* providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => []));
        return diagnostic === undefined ? { providers } : { providers, diagnostic };
      }),
    );

    const loadServerConfig = Effect.gen(function* () {
      const keybindingsConfig = yield* observeConfigStage(
        "keybindings",
        keybindings.loadConfigState,
      );
      const providers = yield* observeConfigStage("providers", providerRegistry.getProviders);
      const discovery = yield* observeConfigStage("discovery", discoveryRegistry.getCatalog);
      const rawSettings = yield* observeConfigStage("settings", serverSettings.getSettings);
      const settings = resolveTextGenByProbeStatus(rawSettings, providers);
      // Same source as workspace `~` expansion, so clients can address home-relative files.
      const homeDir = homedir();

      return {
        cwd: config.cwd,
        ...(homeDir ? { homeDir } : {}),
        storage: {
          notesDir: config.notesDir,
          kanbanDir: config.kanbanDir,
        },
        keybindingsConfigPath: config.keybindingsConfigPath,
        keybindingsRevision: 0,
        keybindingsEditable: true,
        keybindings: keybindingsConfig.keybindings,
        issues: keybindingsConfig.issues,
        providers,
        discovery,
        availableEditors: resolveAvailableEditors(),
        availableTerminals: resolveAvailableTerminals(),
        observability: {
          logsDirectoryPath: config.logsDir,
          localTracingEnabled: true,
          ...(config.otlpTracesUrl !== undefined ? { otlpTracesUrl: config.otlpTracesUrl } : {}),
          otlpTracesEnabled: config.otlpTracesUrl !== undefined,
          ...(config.otlpMetricsUrl !== undefined ? { otlpMetricsUrl: config.otlpMetricsUrl } : {}),
          otlpMetricsEnabled: config.otlpMetricsUrl !== undefined,
        },
        workspaceCapabilities: serverWorkspaceCapabilities({
          remoteAgentEnabled: isRemoteAgentConfigured(),
          stateDir: config.stateDir,
        }),
        settings,
      };
    }).pipe(Effect.flatMap(validateServerConfig));

    return {
      worktreeSql: Option.getOrUndefined(sql),
      activateCliProxy,
      assertLocalGitExecutionTarget,
      automationScheduleRepository,
      checkpointDiffQuery,
      config,
      dispatchNormalizedCommand: commandDispatch.dispatchNormalizedCommand,
      dispatchShellCommand,
      discoveryRegistry,
      desktopSupervisorDelivery,
      connectionDiagnostics,
      eventLogMaintenance,
      threadBranchCopy,
      fileSystem,
      git,
      gitManager,
      gitStatus,
      gitStatusBroadcaster,
      handoffJobs,
      v2ThreadToolsSetup,
      keybindings,
      lifecycleEvents,
      loadServerConfig,
      mobileRemoteControl,
      normalizeDispatchCommand: (command: Parameters<typeof normalizeDispatchCommand>[0]) =>
        normalizeDispatchCommand(command).pipe(
          Effect.provideService(OrchestrationEngineService, orchestrationEngine),
          Effect.provideService(ProviderRegistry, providerRegistry),
        ),
      open,
      orchestrationEngine,
      projectSetupScriptRunner,
      projectionNotes,
      projectionKanban,
      projectionThreadRepository,
      projectionProjectRepository,
      monitorInstanceId,
      projectionSnapshotQuery,
      projectionCatalogQuery,
      projectionOperationalStateQuery,
      providerRegistry,
      providerService,
      refreshGitStatus,
      remoteGitStatusInvalidation,
      schedulerReactor,
      serverCommandId: commandDispatch.serverCommandId,
      serverSettings,
      startup,
      terminalManager,
      terminalActivity: Option.getOrUndefined(terminalActivity),
      threadShellRunner,
      threadRetention,
      toDispatchCommandError,
      workspaceEntries,
      workspaceFileSystem,
      workspaceRuntime,
      // Read before any router wraps workspaceRuntime, so mutations keep their own backend choice.
      workspaceMutations: workspaceRuntime.mutations,
      remoteAgentHealth: Option.getOrUndefined(remoteAgentHealth),
      remoteAgentInstaller: Option.getOrUndefined(remoteAgentInstaller),
      remoteAgentInstallOperations: Option.getOrUndefined(remoteAgentInstallOperations),
      remoteAgentRestart: Option.getOrUndefined(remoteAgentRestart),
      remoteAgentTransferProxy: Option.getOrUndefined(remoteAgentTransferProxy),
      remoteAgentUpdateCoordinator: Option.getOrUndefined(remoteAgentUpdateCoordinator) as
        | RemoteAgentUpdateCoordinatorShape
        | undefined,
    };
  });

export type WsRpcContext =
  ReturnType<typeof makeWsRpcContext> extends Effect.Effect<infer A, any, any> ? A : never;
