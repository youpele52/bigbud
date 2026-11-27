import type { RemoteBackendRelayNativeApi } from "@bigbud/contracts/server/remoteBackendRelay.ts";
import type { TerminalRpcClient } from "./wsRpcClient.terminal.types";
import type { OrganizationRpcClient } from "./wsRpcClient.organization.ts";
import type { BranchCopyRpcMethods } from "./wsRpcClient.branchCopy";
import type { DetailPagingRpcMethods } from "./wsRpcClient.detailPaging";
import type { DatabaseCompactionRpcMethods } from "./wsRpcClient.databaseCompaction";
import type { RemoteRuntimeUpdateRpcMethods } from "./wsRpcClient.remoteBackendUpdate";
import type { MetadataWarningRpcMethods } from "./wsRpcClient.metadataWarnings";
import type { BackendDrainRpcMethods } from "./wsRpcClient.backendDrain";
import type { SshOwnerAdmissionRpcMethods } from "./wsRpcClient.sshOwnerAdmission";
import {
  type GitActionProgressEvent,
  type GitGetCommitDetailsInput,
  type GitGetCommitDetailsResult,
  type GitListCommitsInput,
  type GitListCommitsResult,
  type GitReadWorkingTreeDiffInput,
  type GitReadWorkingTreeDiffResult,
  type GitRunStackedActionInput,
  type GitRunStackedActionResult,
  type GitStatusInput,
  type GitStatusStreamEvent,
  type KanbanCard,
  type KanbanCreateInput,
  type KanbanDeleteInput,
  type KanbanDeleteResult,
  type KanbanGetInput,
  type KanbanListInput,
  type KanbanListResult,
  type KanbanMoveInput,
  type KanbanReorderInput,
  type KanbanUpdateInput,
  type NativeApi,
  type Note,
  type NotesCreateInput,
  type NotesDeleteInput,
  type NotesDeleteResult,
  type NotesGetInput,
  type NotesListInput,
  type NotesListResult,
  type NotesUpdateInput,
  ORCHESTRATION_WS_METHODS,
  type ProjectDirectoryWatchEvent,
  type ProjectDirectoryWatchInput,
  type ServerAutomationResult,
  type ServerCreateAutomationInput,
  type ServerCreateOwnedAutomationInput,
  type ServerCreateMobileRemotePairingInput,
  type ServerDeleteAutomationInput,
  type ServerExportThreadContextInput,
  type ServerExportThreadContextResult,
  type ServerGetHandoffJobInput,
  type ServerHandoffJob,
  type ServerGetAutomationInput,
  type ServerGetAutomationResult,
  type ServerGetUsageSummaryInput,
  type ProviderStopSubagentInput,
  type ServerListAllAutomationsInput,
  type ServerListAllAutomationsResult,
  type ServerListAutomationRunsInput,
  type ServerListAutomationRunsResult,
  type ServerListAutomationsInput,
  type ServerListAutomationsResult,
  type ServerListMobileRemoteSessionsResult,
  type ServerMobileRemotePairing,
  type ServerPauseAutomationInput,
  type ServerResumeAutomationInput,
  type ServerRevokeMobileRemoteSessionInput,
  type ServerSettingsPatch,
  type ServerStartHandoffJobInput,
  type ServerTriggerAutomationInput,
  type ServerTriggerAutomationResult,
  type ServerUpdateAutomationInput,
  type ServerUsageSummaryResult,
  type TeachListProjectsInput,
  type TeachListProjectsResult,
  type ThinkingActivityDeltaEvent,
  type OrchestrationDeliverySubscriptionInput,
  type VisibleBrowserCommandResult,
  type VisibleBrowserLeaseRevokeInput,
  type VisibleBrowserLeaseSnapshot,
  type VisibleBrowserRendererId,
  WS_METHODS,
} from "@bigbud/contracts";
import { Effect, Stream } from "effect";
import type {
  ServerPreviewThreadRetentionInput,
  ServerSetThreadRetentionPolicyInput,
  ServerStartThreadRetentionInput,
  ServerThreadRetentionPreview,
  ServerThreadRetentionRun,
  ServerGetThreadRetentionRunInput,
  ServerListThreadRetentionRunsInput,
  ServerListThreadRetentionRunsResult,
} from "@bigbud/contracts/server/threadRetention";

import type { WsRpcProtocolClient } from "./protocol";
import type { SubscriptionRetryDelay } from "./wsTransport.retry";
import type { WsInitialApplicationDeadline } from "./wsTransport.initialValue";
import type { WsRpcMonitorMethods } from "./wsRpcClient.monitor.types";
import type { WsRpcRemoteAgentMethods } from "./wsRpcClient.remoteAgent.types";

export type RpcTag = keyof WsRpcProtocolClient & string;
type RpcMethod<TTag extends RpcTag> = WsRpcProtocolClient[TTag];
type RpcInput<TTag extends RpcTag> = Parameters<RpcMethod<TTag>>[0];

export interface StreamSubscriptionOptions {
  readonly initialApplication?: WsInitialApplicationDeadline;
  readonly retryDelay?: SubscriptionRetryDelay;
  readonly onError?: (error: unknown) => void;
  readonly onResubscribe?: () => void;
  readonly shouldRetry?: (error: unknown) => boolean;
}

export type RpcUnaryMethod<TTag extends RpcTag, TOptions extends unknown[] = []> =
  RpcMethod<TTag> extends (input: any, options?: any) => Effect.Effect<infer TSuccess, any, any>
    ? (input: RpcInput<TTag>, ...options: TOptions) => Promise<TSuccess>
    : never;

export type RpcUnaryNoArgMethod<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Effect.Effect<infer TSuccess, any, any>
    ? () => Promise<TSuccess>
    : never;

export type RpcStreamMethod<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Stream.Stream<infer TEvent, any, any>
    ? (listener: (event: TEvent) => void, options?: StreamSubscriptionOptions) => () => void
    : never;

export interface GitRunStackedActionOptions {
  readonly onProgress?: (event: GitActionProgressEvent) => void;
}

export interface WsRpcClient {
  readonly organization: OrganizationRpcClient;
  readonly worktrees: NonNullable<NativeApi["worktrees"]>;
  readonly search: NativeApi["search"];
  readonly dispose: () => Promise<void>;
  readonly reconnect: () => Promise<void>;
  /** Skips the current reconnect backoff wait; returns whether a wait was cut short. */
  readonly reconnectNow: () => boolean;
  readonly computerUse: {
    readonly subscribeActivity: RpcStreamMethod<typeof WS_METHODS.subscribeComputerUseActivity>;
    readonly stop: RpcUnaryNoArgMethod<typeof WS_METHODS.computerUseStop>;
  };
  readonly terminal: TerminalRpcClient;
  readonly browser: {
    readonly completeCommand: (input: VisibleBrowserCommandResult) => Promise<void>;
    readonly revokeLease: (input: VisibleBrowserLeaseRevokeInput) => Promise<void>;
    readonly getLeases: (input: {
      readonly rendererId: VisibleBrowserRendererId;
    }) => Promise<ReadonlyArray<VisibleBrowserLeaseSnapshot>>;
    readonly onCommand: (
      rendererId: VisibleBrowserRendererId,
      listener: Parameters<RpcStreamMethod<typeof WS_METHODS.subscribeVisibleBrowserCommands>>[0],
      options?: StreamSubscriptionOptions,
    ) => () => void;
  };
  readonly projects: {
    readonly listDirectory: RpcUnaryMethod<typeof WS_METHODS.projectsListDirectory>;
    readonly onDirectoryChange: (
      input: ProjectDirectoryWatchInput,
      listener: (event: ProjectDirectoryWatchEvent) => void,
      options?: StreamSubscriptionOptions,
    ) => () => void;
    readonly readFilePreview: RpcUnaryMethod<typeof WS_METHODS.projectsReadFilePreview>;
    readonly searchFileContents: RpcUnaryMethod<typeof WS_METHODS.projectsSearchFileContents>;
    readonly searchEntries: RpcUnaryMethod<typeof WS_METHODS.projectsSearchEntries>;
    readonly writeFile: RpcUnaryMethod<typeof WS_METHODS.projectsWriteFile>;
    readonly entryActions: RpcUnaryMethod<typeof WS_METHODS.projectsEntryActions>;
    readonly createDirectory: RpcUnaryMethod<typeof WS_METHODS.projectsCreateDirectory>;
    readonly deleteEntry: RpcUnaryMethod<typeof WS_METHODS.projectsDeleteEntry>;
  };
  readonly notes: {
    readonly list: (input: NotesListInput) => Promise<NotesListResult>;
    readonly get: (input: NotesGetInput) => Promise<Note>;
    readonly create: (input: NotesCreateInput) => Promise<Note>;
    readonly update: (input: NotesUpdateInput) => Promise<Note>;
    readonly delete: (input: NotesDeleteInput) => Promise<NotesDeleteResult>;
  };
  readonly kanban: {
    readonly list: (input: KanbanListInput) => Promise<KanbanListResult>;
    readonly get: (input: KanbanGetInput) => Promise<KanbanCard>;
    readonly create: (input: KanbanCreateInput) => Promise<KanbanCard>;
    readonly update: (input: KanbanUpdateInput) => Promise<KanbanCard>;
    readonly delete: (input: KanbanDeleteInput) => Promise<KanbanDeleteResult>;
    readonly move: (input: KanbanMoveInput) => Promise<KanbanCard>;
    readonly reorder: (input: KanbanReorderInput) => Promise<KanbanCard>;
  };
  readonly teach: {
    readonly listProjects: (input: TeachListProjectsInput) => Promise<TeachListProjectsResult>;
  };
  readonly shell: {
    readonly openInEditor: (input: {
      readonly cwd: Parameters<NativeApi["shell"]["openInEditor"]>[0];
      readonly editor: Parameters<NativeApi["shell"]["openInEditor"]>[1];
    }) => ReturnType<NativeApi["shell"]["openInEditor"]>;
    readonly openInTerminal: (input: {
      readonly cwd: Parameters<NativeApi["shell"]["openInTerminal"]>[0];
      readonly terminal: Parameters<NativeApi["shell"]["openInTerminal"]>[1];
    }) => ReturnType<NativeApi["shell"]["openInTerminal"]>;
    readonly openPath: (input: {
      readonly path: Parameters<NativeApi["shell"]["openPath"]>[0];
    }) => ReturnType<NativeApi["shell"]["openPath"]>;
  };
  readonly git: {
    readonly pull: RpcUnaryMethod<typeof WS_METHODS.gitPull>;
    readonly refreshStatus: RpcUnaryMethod<typeof WS_METHODS.gitRefreshStatus>;
    readonly listCommits: (input: GitListCommitsInput) => Promise<GitListCommitsResult>;
    readonly getCommitDetails: (
      input: GitGetCommitDetailsInput,
    ) => Promise<GitGetCommitDetailsResult>;
    readonly getCommitFileDiff: RpcUnaryMethod<typeof WS_METHODS.gitGetCommitFileDiff>;
    readonly readWorkingTreeDiff: (
      input: GitReadWorkingTreeDiffInput,
    ) => Promise<GitReadWorkingTreeDiffResult>;
    readonly onStatus: (
      input: GitStatusInput,
      listener: (event: GitStatusStreamEvent) => void,
    ) => () => void;
    readonly runStackedAction: (
      input: GitRunStackedActionInput,
      options?: GitRunStackedActionOptions,
    ) => Promise<GitRunStackedActionResult>;
    readonly listBranches: RpcUnaryMethod<typeof WS_METHODS.gitListBranches>;
    readonly createWorktree: RpcUnaryMethod<typeof WS_METHODS.gitCreateWorktree>;
    readonly removeWorktree: RpcUnaryMethod<typeof WS_METHODS.gitRemoveWorktree>;
    readonly createBranch: RpcUnaryMethod<typeof WS_METHODS.gitCreateBranch>;
    readonly renameBranch: RpcUnaryMethod<typeof WS_METHODS.gitRenameBranch>;
    readonly deleteBranch: RpcUnaryMethod<typeof WS_METHODS.gitDeleteBranch>;
    readonly checkout: RpcUnaryMethod<typeof WS_METHODS.gitCheckout>;
    readonly init: RpcUnaryMethod<typeof WS_METHODS.gitInit>;
    readonly fetch: RpcUnaryMethod<typeof WS_METHODS.gitFetch>;
    readonly discardChanges: RpcUnaryMethod<typeof WS_METHODS.gitDiscardChanges>;
    readonly resolvePullRequest: RpcUnaryMethod<typeof WS_METHODS.gitResolvePullRequest>;
    readonly preparePullRequestThread: RpcUnaryMethod<
      typeof WS_METHODS.gitPreparePullRequestThread
    >;
  };
  readonly server: RemoteBackendRelayNativeApi &
    RemoteRuntimeUpdateRpcMethods &
    DatabaseCompactionRpcMethods & {
      readonly ping: RpcUnaryNoArgMethod<typeof WS_METHODS.serverPing>;
      readonly getConfig: RpcUnaryNoArgMethod<typeof WS_METHODS.serverGetConfig>;
      readonly refreshProviders: RpcUnaryNoArgMethod<typeof WS_METHODS.serverRefreshProviders>;
      readonly refreshUsageLimits: RpcUnaryNoArgMethod<typeof WS_METHODS.serverRefreshUsageLimits>;
      readonly activateCliProxy: RpcUnaryNoArgMethod<typeof WS_METHODS.serverActivateCliProxy>;
      readonly verifyExecutionTarget: RpcUnaryMethod<typeof WS_METHODS.serverVerifyExecutionTarget>;
      readonly listSshConfigHosts: RpcUnaryMethod<typeof WS_METHODS.serverListSshConfigHosts>;
      readonly listRemoteFolders: RpcUnaryMethod<typeof WS_METHODS.serverListRemoteFolders>;
      readonly installRemoteAgent: RpcUnaryMethod<typeof WS_METHODS.serverInstallRemoteAgent>;
      readonly connectRemoteAgent: RpcUnaryMethod<typeof WS_METHODS.serverConnectRemoteAgent>;
      readonly getRemoteAgentUpdateStatus: RpcUnaryMethod<
        typeof WS_METHODS.serverGetRemoteAgentUpdateStatus
      >;
      readonly unlockSshKey: RpcUnaryMethod<typeof WS_METHODS.serverUnlockSshKey>;
      readonly unlockSshPassword: RpcUnaryMethod<typeof WS_METHODS.serverUnlockSshPassword>;
      readonly trustSshHost: RpcUnaryMethod<typeof WS_METHODS.serverTrustSshHost>;
      readonly sshKeyboardInteractive: RpcUnaryMethod<
        typeof WS_METHODS.serverSshKeyboardInteractive
      >;
      readonly upsertKeybinding: RpcUnaryMethod<typeof WS_METHODS.serverUpsertKeybinding>;
      readonly getSettings: RpcUnaryNoArgMethod<typeof WS_METHODS.serverGetSettings>;
      readonly updateSettings: (
        patch: ServerSettingsPatch,
      ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverUpdateSettings>>;
      readonly previewThreadRetention: (
        input: ServerPreviewThreadRetentionInput,
      ) => Promise<ServerThreadRetentionPreview>;
      readonly startThreadRetention: (
        input: ServerStartThreadRetentionInput,
      ) => Promise<ServerThreadRetentionRun>;
      readonly getThreadRetentionRun: (
        input: ServerGetThreadRetentionRunInput,
      ) => Promise<ServerThreadRetentionRun>;
      readonly listThreadRetentionRuns: (
        input: ServerListThreadRetentionRunsInput,
      ) => Promise<ServerListThreadRetentionRunsResult>;
      readonly setThreadRetentionPolicy: (
        input: ServerSetThreadRetentionPolicyInput,
      ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverSetThreadRetentionPolicy>>;
      readonly setThreadPinned: RpcUnaryMethod<typeof WS_METHODS.serverSetThreadPinned>;
      readonly readDocumentUrl: RpcUnaryMethod<
        typeof WS_METHODS.serverReadDocumentUrl,
        [options?: { readonly signal?: AbortSignal }]
      >;
      readonly writeHandoffDocument: RpcUnaryMethod<typeof WS_METHODS.serverWriteHandoffDocument>;
      readonly retryTextGeneration: (
        input: import("@bigbud/contracts/server/rpc.textGeneration.ts").RetryThreadTextGenerationInput,
      ) => Promise<void>;
      readonly startHandoffJob: (input: ServerStartHandoffJobInput) => Promise<ServerHandoffJob>;
      readonly getHandoffJob: (input: ServerGetHandoffJobInput) => Promise<ServerHandoffJob>;
      readonly getOpencodeV2ThreadToolsSetup: (
        input: ServerOpencodeV2ThreadToolsSetupInput,
      ) => Promise<ServerOpencodeV2ThreadToolsSetupResult>;
      readonly copilotRuntime: RpcUnaryMethod<typeof WS_METHODS.serverCopilotRuntime>;
      readonly peerPairing: RpcUnaryMethod<typeof WS_METHODS.serverPeerPairing>;
      readonly createMobileRemotePairing: (
        input: ServerCreateMobileRemotePairingInput,
      ) => Promise<ServerMobileRemotePairing>;
      readonly listMobileRemoteSessions: () => Promise<ServerListMobileRemoteSessionsResult>;
      readonly revokeMobileRemoteSession: (
        input: ServerRevokeMobileRemoteSessionInput,
      ) => Promise<void>;
      readonly exportThreadContext: (
        input: ServerExportThreadContextInput,
      ) => Promise<ServerExportThreadContextResult>;
      readonly getAutomation: (
        input: ServerGetAutomationInput,
      ) => Promise<ServerGetAutomationResult>;
      readonly listAutomations: (
        input: ServerListAutomationsInput,
      ) => Promise<ServerListAutomationsResult>;
      readonly listAllAutomations: (
        input?: ServerListAllAutomationsInput,
      ) => Promise<ServerListAllAutomationsResult>;
      readonly createAutomation: (
        input: ServerCreateAutomationInput,
      ) => Promise<ServerAutomationResult>;
      readonly createOwnedAutomation: (
        input: ServerCreateOwnedAutomationInput,
      ) => Promise<ServerAutomationResult>;
      readonly updateAutomation: (
        input: ServerUpdateAutomationInput,
      ) => Promise<ServerAutomationResult>;
      readonly pauseAutomation: (input: ServerPauseAutomationInput) => Promise<void>;
      readonly resumeAutomation: (input: ServerResumeAutomationInput) => Promise<void>;
      readonly deleteAutomation: (input: ServerDeleteAutomationInput) => Promise<void>;
      readonly triggerAutomation: (
        input: ServerTriggerAutomationInput,
      ) => Promise<ServerTriggerAutomationResult>;
      readonly listAutomationRuns: (
        input: ServerListAutomationRunsInput,
      ) => Promise<ServerListAutomationRunsResult>;
      readonly getUsageSummary: (
        input: ServerGetUsageSummaryInput,
      ) => Promise<ServerUsageSummaryResult>;
      readonly stopSubagent: (input: ProviderStopSubagentInput) => Promise<void>;
      readonly providerControls: RpcUnaryMethod<typeof WS_METHODS.providerControls>;
      readonly getWsConnectionDiagnostics: RpcUnaryMethod<
        typeof WS_METHODS.serverGetWsConnectionDiagnostics
      >;
      readonly subscribeConfig: RpcStreamMethod<typeof WS_METHODS.subscribeServerConfig>;
      readonly subscribeLifecycle: RpcStreamMethod<typeof WS_METHODS.subscribeServerLifecycle>;
    } & WsRpcMonitorMethods &
    WsRpcRemoteAgentMethods &
    MetadataWarningRpcMethods &
    BackendDrainRpcMethods &
    SshOwnerAdmissionRpcMethods;
  readonly orchestration: DetailPagingRpcMethods &
    BranchCopyRpcMethods & {
      readonly getSidebarThreadCatalog: RpcUnaryMethod<
        typeof ORCHESTRATION_WS_METHODS.getSidebarThreadCatalog
      >;
      readonly getStartupProjectCatalog: RpcUnaryMethod<
        typeof ORCHESTRATION_WS_METHODS.getStartupProjectCatalog
      >;
      readonly searchConversationMessages: RpcUnaryMethod<
        typeof ORCHESTRATION_WS_METHODS.searchConversationMessages
      >;
      readonly getProjectThreadSummaries: RpcUnaryMethod<
        typeof ORCHESTRATION_WS_METHODS.getProjectThreadSummaries
      >;
      readonly getOrganizationThreadSummaries: RpcUnaryMethod<
        typeof ORCHESTRATION_WS_METHODS.getOrganizationThreadSummaries
      >;
      readonly getSelectedThreadDetail: RpcUnaryMethod<
        typeof ORCHESTRATION_WS_METHODS.getSelectedThreadDetail
      >;
      readonly getThreadOwnership: RpcUnaryMethod<
        typeof ORCHESTRATION_WS_METHODS.getThreadOwnership
      >;
      readonly getCommandOutcome: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getCommandOutcome>;
      readonly dispatchCommand: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.dispatchCommand>;
      readonly getTurnDiff: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getTurnDiff>;
      readonly getFullThreadDiff: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getFullThreadDiff>;
      readonly replayEvents: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.replayEvents>;
      readonly acknowledgeDelivery: RpcUnaryMethod<
        typeof ORCHESTRATION_WS_METHODS.acknowledgeDelivery
      >;
      readonly acknowledgeDeliveryBaseline: RpcUnaryMethod<
        typeof ORCHESTRATION_WS_METHODS.acknowledgeDeliveryBaseline
      >;
      readonly onDomainEvent: (
        input: () => OrchestrationDeliverySubscriptionInput,
        listener: Parameters<
          RpcStreamMethod<typeof WS_METHODS.subscribeOrchestrationDomainEvents>
        >[0],
        options?: StreamSubscriptionOptions,
      ) => () => void;
      readonly onThinkingDelta: (
        listener: (event: ThinkingActivityDeltaEvent) => void,
        options?: StreamSubscriptionOptions,
      ) => () => void;
    };
}
import type {
  ServerOpencodeV2ThreadToolsSetupInput,
  ServerOpencodeV2ThreadToolsSetupResult,
} from "@bigbud/contracts/server/server.opencodeV2ThreadToolsSetup";
