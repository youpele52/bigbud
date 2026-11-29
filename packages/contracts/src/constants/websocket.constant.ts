/**
 * WebSocket RPC method names for the bigbud server.
 *
 * These method names are used for client-server communication over WebSocket.
 * Each method corresponds to a specific RPC endpoint.
 *
 * @see packages/contracts/src/rpc.ts for RPC schema definitions
 * @see APP_SERVER_NAME
 */
export const WS_METHODS = {
  serverListRemoteBackendRelayProfiles: "server.listRemoteBackendRelayProfiles",
  serverOpenRemoteBackendRelay: "server.openRemoteBackendRelay",
  serverCloseRemoteBackendRelay: "server.closeRemoteBackendRelay",
  serverSetupRemoteBackend: "server.setupRemoteBackend",
  serverGetRemoteBackendDetails: "server.getRemoteBackendDetails",
  serverStopRemoteBackend: "server.stopRemoteBackend",
  serverConvertWorkspaceMode: "server.convertWorkspaceMode",
  serverRequestRemoteRuntimeUpdate: "server.requestRemoteRuntimeUpdate",
  serverGetRemoteRuntimeUpdateStatus: "server.getRemoteRuntimeUpdateStatus",
  serverConsentRemoteRuntimeUpdateInterruption: "server.consentRemoteRuntimeUpdateInterruption",
  serverCancelRemoteRuntimeUpdate: "server.cancelRemoteRuntimeUpdate",
  serverGetProviderProvisioningStatus: "server.getProviderProvisioningStatus",
  serverProvisionProvider: "server.provisionProvider",
  // Project registry methods
  projectsList: "projects.list",
  projectsAdd: "projects.add",
  projectsRemove: "projects.remove",
  projectsSearchEntries: "projects.searchEntries",
  projectsSearchFileContents: "projects.searchFileContents",
  searchQuery: "search.query",
  projectsListDirectory: "projects.listDirectory",
  subscribeProjectDirectoryChanges: "subscribeProjectDirectoryChanges",
  projectsReadFilePreview: "projects.readFilePreview",
  projectsWriteFile: "projects.writeFile",
  projectsWriteFileProgress: "projects.writeFileProgress",
  projectsWriteFileUpload: "projects.writeFileUpload",
  projectsReadFilePreviewPart: "projects.readFilePreviewPart",
  projectsStatFile: "projects.statFile",
  projectsEntryActions: "projects.entryActions",
  projectsCreateDirectory: "projects.createDirectory",
  projectsDeleteEntry: "projects.deleteEntry",

  // Notes methods
  notesList: "notes.list",
  notesGet: "notes.get",
  notesCreate: "notes.create",
  notesUpdate: "notes.update",
  notesDelete: "notes.delete",

  // Kanban methods
  kanbanList: "kanban.list",
  kanbanGet: "kanban.get",
  kanbanCreate: "kanban.create",
  kanbanUpdate: "kanban.update",
  kanbanDelete: "kanban.delete",
  kanbanMove: "kanban.move",
  kanbanReorder: "kanban.reorder",

  // Teach / learning projects
  teachListProjects: "teach.listProjects",

  // Shell methods
  shellOpenInEditor: "shell.openInEditor",
  shellOpenInTerminal: "shell.openInTerminal",
  shellOpenPath: "shell.openPath",

  // Git methods
  gitPull: "git.pull",
  gitRefreshStatus: "git.refreshStatus",
  gitRunStackedAction: "git.runStackedAction",
  gitListBranches: "git.listBranches",
  gitListCommits: "git.listCommits",
  gitGetCommitDetails: "git.getCommitDetails",
  gitGetCommitFileDiff: "git.getCommitFileDiff",
  gitReadWorkingTreeDiff: "git.readWorkingTreeDiff",
  gitCreateWorktree: "git.createWorktree",
  gitRemoveWorktree: "git.removeWorktree",
  gitCreateBranch: "git.createBranch",
  gitRenameBranch: "git.renameBranch",
  gitDeleteBranch: "git.deleteBranch",
  gitCheckout: "git.checkout",
  gitInit: "git.init",
  gitFetch: "git.fetch",
  gitDiscardChanges: "git.discardChanges",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  // Terminal methods
  terminalOpen: "terminal.open",
  terminalWslDistributions: "terminal.wslDistributions",
  terminalShellProfiles: "terminal.shellProfiles",
  terminalSnapshot: "terminal.snapshot",
  terminalRemoteInventory: "terminal.remoteInventory",
  terminalRemoteAttach: "terminal.remoteAttach",
  terminalRemoteDetach: "terminal.remoteDetach",
  terminalRemoteStop: "terminal.remoteStop",
  terminalRetainedShellOwners: "terminal.retainedShellOwners",
  terminalForgetRetainedShellOwners: "terminal.forgetRetainedShellOwners",
  terminalProjectRetainedShellOwners: "terminal.projectRetainedShellOwners",
  terminalForgetProjectRetainedShellOwners: "terminal.forgetProjectRetainedShellOwners",
  terminalRecovery: "terminal.recovery",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalRestart: "terminal.restart",
  terminalClose: "terminal.close",
  terminalOutputAck: "terminal.outputAck",
  terminalSearch: "terminal.search",
  terminalView: "terminal.view",
  terminalStagePasteFile: "terminal.stagePasteFile",
  terminalKeepOpen: "terminal.keepOpen",
  terminalRetrySetup: "terminal.retrySetup",
  terminalCloseDrainingHosts: "terminal.closeDrainingHosts",

  // Server meta
  serverPing: "server.ping",
  serverReportWsConnectionDiagnostics: "server.reportWsConnectionDiagnostics",
  serverGetWsConnectionDiagnostics: "server.getWsConnectionDiagnostics",
  serverGetConfig: "server.getConfig",
  serverRefreshProviders: "server.refreshProviders",
  serverRefreshUsageLimits: "server.refreshUsageLimits",
  serverActivateCliProxy: "server.activateCliProxy",
  serverVerifyExecutionTarget: "server.verifyExecutionTarget",
  serverListSshConfigHosts: "server.listSshConfigHosts",
  serverSampleSshMonitor: "server.sampleSshMonitor",
  serverListConnectedSshMonitors: "server.listConnectedSshMonitors",
  serverListRemoteFolders: "server.listRemoteFolders",
  serverProbeRemoteHostProviders: "server.probeRemoteHostProviders",
  serverInstallRemoteAgent: "server.installRemoteAgent",
  serverGetRemoteAgentManualInstall: "server.getRemoteAgentManualInstall",
  serverRemoveRemoteAgent: "server.removeRemoteAgent",
  serverConnectRemoteAgent: "server.connectRemoteAgent",
  serverRestartRemoteAgent: "server.restartRemoteAgent",
  serverGetRemoteAgentRestartStatus: "server.getRemoteAgentRestartStatus",
  serverGetRemoteAgentUpdateStatus: "server.getRemoteAgentUpdateStatus",
  serverDisconnectExecutionTarget: "server.disconnectExecutionTarget",
  serverConnectExecutionTarget: "server.connectExecutionTarget",
  serverListDisconnectedExecutionTargets: "server.listDisconnectedExecutionTargets",
  serverUnlockSshKey: "server.unlockSshKey",
  serverUnlockSshPassword: "server.unlockSshPassword",
  serverTrustSshHost: "server.trustSshHost",
  serverSshKeyboardInteractive: "server.sshKeyboardInteractive",
  serverApproveSshProxyCommand: "server.approveSshProxyCommand",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverGetSettings: "server.getSettings",
  serverUpdateSettings: "server.updateSettings",
  serverPreviewThreadRetention: "server.previewThreadRetention",
  serverStartThreadRetention: "server.startThreadRetention",
  serverGetThreadRetentionRun: "server.getThreadRetentionRun",
  serverListThreadRetentionRuns: "server.listThreadRetentionRuns",
  serverSetThreadRetentionPolicy: "server.setThreadRetentionPolicy",
  serverSetThreadPinned: "server.setThreadPinned",
  serverReadDocumentUrl: "server.readDocumentUrl",
  serverWriteHandoffDocument: "server.writeHandoffDocument",
  serverExportThreadContext: "server.exportThreadContext",
  serverStartHandoffJob: "server.startHandoffJob",
  serverRetryTextGeneration: "server.retryTextGeneration",
  serverGetHandoffJob: "server.getHandoffJob",
  serverGetOpencodeV2ThreadToolsSetup: "server.getOpencodeV2ThreadToolsSetup",
  serverCopilotRuntime: "server.copilotRuntime",
  serverPeerPairing: "server.peerPairing",
  serverCreateMobileRemotePairing: "server.createMobileRemotePairing",
  serverListMobileRemoteSessions: "server.listMobileRemoteSessions",
  serverRevokeMobileRemoteSession: "server.revokeMobileRemoteSession",
  serverGetAutomation: "server.getAutomation",
  serverListAutomations: "server.listAutomations",
  serverListAllAutomations: "server.listAllAutomations",
  serverCreateAutomation: "server.createAutomation",
  serverCreateOwnedAutomation: "server.createOwnedAutomation",
  serverUpdateAutomation: "server.updateAutomation",
  serverPauseAutomation: "server.pauseAutomation",
  serverResumeAutomation: "server.resumeAutomation",
  serverDeleteAutomation: "server.deleteAutomation",
  serverTriggerAutomation: "server.triggerAutomation",
  serverListAutomationRuns: "server.listAutomationRuns",
  serverGetUsageSummary: "server.getUsageSummary",
  providerStopSubagent: "provider.stopSubagent",
  providerControls: "provider.controls",
  computerUseStop: "computerUse.stop",

  // Streaming subscriptions
  subscribeGitStatus: "subscribeGitStatus",
  subscribeOrchestrationDomainEvents: "subscribeOrchestrationDomainEvents",
  subscribeThinkingActivityDeltas: "subscribeThinkingActivityDeltas",
  subscribeTerminalEvents: "subscribeTerminalEvents",
  subscribeTerminalSession: "subscribeTerminalSession",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeComputerUseActivity: "subscribeComputerUseActivity",
  subscribeVisibleBrowserCommands: "subscribeVisibleBrowserCommands",
  completeVisibleBrowserCommand: "completeVisibleBrowserCommand",
  revokeVisibleBrowserLease: "revokeVisibleBrowserLease",
  getVisibleBrowserLeases: "getVisibleBrowserLeases",
} as const;

/**
 * Orchestration-specific WebSocket method names.
 *
 * These methods handle orchestration commands and queries for thread management,
 * turn execution, and event replay.
 */
export const ORCHESTRATION_WS_METHODS = {
  getSidebarThreadCatalog: "orchestration.getSidebarThreadCatalog",
  getStartupProjectCatalog: "orchestration.getStartupProjectCatalog",
  searchConversationMessages: "orchestration.searchConversationMessages",
  getProjectThreadSummaries: "orchestration.getProjectThreadSummaries",
  getOrganizationThreadSummaries: "orchestration.getOrganizationThreadSummaries",
  getSelectedThreadDetail: "orchestration.getSelectedThreadDetail",
  getTurnActivities: "orchestration.getTurnActivities",
  getMessageTextChunk: "orchestration.getMessageTextChunk",
  getProjectWorktreePaths: "orchestration.getProjectWorktreePaths",
  startThreadBranch: "orchestration.startThreadBranch",
  getThreadBranchCopy: "orchestration.getThreadBranchCopy",
  getThreadOwnership: "orchestration.getThreadOwnership",
  getCommandOutcome: "orchestration.getCommandOutcome",
  /** Mobile surface only; served from the bounded mobile baseline. Not on the web surface. */
  getSnapshot: "orchestration.getSnapshot",
  dispatchCommand: "orchestration.dispatchCommand",
  getTurnDiff: "orchestration.getTurnDiff",
  getFullThreadDiff: "orchestration.getFullThreadDiff",
  getMobileThread: "orchestration.getMobileThread",
  replayEvents: "orchestration.replayEvents",
  acknowledgeDelivery: "orchestration.acknowledgeDelivery",
  acknowledgeDeliveryBaseline: "orchestration.acknowledgeDeliveryBaseline",
} as const;

/**
 * Largest WebSocket message the server accepts, set explicitly on both runtimes (Node `ws`
 * `maxPayload`, Bun `maxPayloadLength`; E4c review finding 1). The largest legitimate inbound
 * message is a turn carrying `PROVIDER_SEND_TURN_MAX_ATTACHMENTS` (8) attachments of up to
 * 14,000,000 data-URL characters each (about 107 MiB); every patch-save message is far smaller
 * (inline inserts up to 1 MiB, upload parts of 4 MiB, about 5.6 MB as base64). A larger message
 * closes the socket (1009), so nothing may depend on sending more than this in one message.
 */
export const WS_MAX_INBOUND_MESSAGE_BYTES = 128 * 1024 * 1024;
