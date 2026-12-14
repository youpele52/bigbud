import {
  WsServerListRemoteBackendRelayProfilesRpc,
  WsServerOpenRemoteBackendRelayRpc,
  WsServerCloseRemoteBackendRelayRpc,
} from "./rpc.remoteBackendRelay";
import { WsServerSetupRemoteBackendRpc } from "./rpc.remoteBackendDeployment";
import {
  WsServerConvertWorkspaceModeRpc,
  WsServerGetRemoteBackendDetailsRpc,
  WsServerStopRemoteBackendRpc,
} from "./rpc.remoteBackendManagement";
import {
  WsServerCancelRemoteRuntimeUpdateRpc,
  WsServerConsentRemoteRuntimeUpdateInterruptionRpc,
  WsServerGetRemoteRuntimeUpdateStatusRpc,
  WsServerRequestRemoteRuntimeUpdateRpc,
} from "./rpc.remoteBackendUpdate";
import { WsOrganizationStatusRpc, WsOrganizationEngagementRpc } from "./rpc.organizationAutomation";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";
import {
  WsWorktreeOperationsRpc,
  WsWorktreeRecoverRpc,
  WsWorktreeListRpc,
  WsWorktreeCreateRpc,
  WsWorktreeDeleteRpc,
  WsWorktreeSelectRpc,
} from "./rpc.worktrees";
import { WS_METHODS } from "../constants/websocket.constant";
import { WsTransferRpcs } from "../transfer/transfer.rpc.group";
import { TerminalRpcs } from "./rpc.terminalGroup";
import { WsOrchestrationGetOrganizationThreadSummariesRpc } from "./rpc.organization";
import {
  WsOrchestrationGetMessageTextChunkRpc,
  WsOrchestrationGetProjectWorktreePathsRpc,
  WsOrchestrationGetTurnActivitiesRpc,
} from "./rpc.detailPaging";
import {
  WsOrchestrationGetThreadBranchCopyRpc,
  WsOrchestrationStartThreadBranchRpc,
} from "./rpc.branchCopy";
import { WsGitGetCommitFileDiffRpc } from "./rpc.gitHistory";
import {
  WsKanbanCreateRpc,
  WsKanbanDeleteRpc,
  WsKanbanGetRpc,
  WsKanbanListRpc,
  WsKanbanMoveRpc,
  WsKanbanReorderRpc,
  WsKanbanUpdateRpc,
  WsNotesCreateRpc,
  WsNotesDeleteRpc,
  WsNotesGetRpc,
  WsNotesListRpc,
  WsNotesUpdateRpc,
  WsProjectsListDirectoryRpc,
  WsProjectsReadFilePreviewRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsSearchFileContentsRpc,
  WsProjectsWriteFileRpc,
  WsProjectsWritePatchRpcs,
  WsProjectsEntryActionsRpc,
  WsProjectsCreateDirectoryRpc,
  WsProjectsDeleteEntryRpc,
  WsSubscribeProjectDirectoryChangesRpc,
  WsTeachListProjectsRpc,
} from "./rpc.workspace";
import {
  WsServerCreateAutomationRpc,
  WsServerCreateOwnedAutomationRpc,
  WsServerDeleteAutomationRpc,
  WsServerGetAutomationRpc,
  WsServerListAllAutomationsRpc,
  WsServerListAutomationRunsRpc,
  WsServerListAutomationsRpc,
  WsServerPauseAutomationRpc,
  WsServerResumeAutomationRpc,
  WsServerTriggerAutomationRpc,
  WsServerUpdateAutomationRpc,
} from "./rpc.automation";
import { WsServerGetUsageSummaryRpc, WsServerRefreshUsageLimitsRpc } from "./rpc.usage";
import {
  WsServerGetWsConnectionDiagnosticsRpc,
  WsServerReportWsConnectionDiagnosticsRpc,
} from "./rpc.connectionDiagnostics";
import { WsProviderStopSubagentRpc } from "./rpc.subagents";
import { WsProviderControlsRpc } from "./rpc.providerControls";
import {
  WsServerPreviewThreadRetentionRpc,
  WsServerSetThreadRetentionPolicyRpc,
  WsServerStartThreadRetentionRpc,
  WsServerGetThreadRetentionRunRpc,
  WsServerListThreadRetentionRunsRpc,
} from "./rpc.retention";
import {
  WsGitCheckoutRpc,
  WsGitCreateBranchRpc,
  WsGitRenameBranchRpc,
  WsGitDeleteBranchRpc,
  WsGitCreateWorktreeRpc,
  WsGitDiscardChangesRpc,
  WsGitFetchRpc,
  WsGitGetCommitDetailsRpc,
  WsGitInitRpc,
  WsGitListBranchesRpc,
  WsGitListCommitsRpc,
  WsGitPreparePullRequestThreadRpc,
  WsGitPullRpc,
  WsGitReadWorkingTreeDiffRpc,
  WsGitRefreshStatusRpc,
  WsGitRemoveWorktreeRpc,
  WsGitResolvePullRequestRpc,
  WsGitRunStackedActionRpc,
  WsServerActivateCliProxyRpc,
  WsServerCreateMobileRemotePairingRpc,
  WsServerExportThreadContextRpc,
  WsServerGetConfigRpc,
  WsServerGetHandoffJobRpc,
  WsServerGetSettingsRpc,
  WsServerInstallRemoteAgentRpc,
  WsServerConnectRemoteAgentRpc,
  WsServerListMobileRemoteSessionsRpc,
  WsServerPingRpc,
  WsServerReadDocumentUrlRpc,
  WsServerRefreshProvidersRpc,
  WsServerRevokeMobileRemoteSessionRpc,
  WsServerStartHandoffJobRpc,
  WsServerSetThreadPinnedRpc,
  WsServerUnlockSshKeyRpc,
  WsServerUnlockSshPasswordRpc,
  WsServerUpdateSettingsRpc,
  WsServerVerifyExecutionTargetRpc,
  WsServerWriteHandoffDocumentRpc,
  WsShellOpenInEditorRpc,
  WsShellOpenInTerminalRpc,
  WsShellOpenPathRpc,
  WsSubscribeGitStatusRpc,
} from "./rpc.core";
import { WsKeybindingsRpcs } from "./rpc.keybindings";
import {
  WsServerGetRemoteAgentManualInstallRpc,
  WsServerRemoveRemoteAgentRpc,
  WsServerGetRemoteAgentUpdateStatusRpc,
  WsServerRestartRemoteAgentRpc,
  WsServerGetRemoteAgentRestartStatusRpc,
  WsServerDisconnectExecutionTargetRpc,
  WsServerConnectExecutionTargetRpc,
  WsServerListDisconnectedExecutionTargetsRpc,
} from "./rpc.remoteAgent";
import { WsServerListSshConfigHostsRpc } from "./rpc.sshConfig";
import { WsServerSampleSshMonitorRpc, WsServerListConnectedSshMonitorsRpc } from "./rpc.sshMonitor";
import { WsServerListRemoteFoldersRpc } from "./rpc.remoteFolders";
import { WsServerProbeRemoteHostProvidersRpc } from "./rpc.remoteHostProviders";
import { WsSearchQueryRpc } from "./rpc.search";
import { WsServerTrustSshHostRpc } from "./rpc.sshHostTrust";
import { WsServerSshKeyboardInteractiveRpc } from "./rpc.sshKeyboardInteractive";
import { WsServerApproveSshProxyCommandRpc } from "./rpc.sshProxyApproval";
import {
  WsOrchestrationAcknowledgeDeliveryRpc,
  WsOrchestrationAcknowledgeDeliveryBaselineRpc,
  WsOrchestrationDispatchCommandRpc,
  WsOrchestrationGetCommandOutcomeRpc,
  WsOrchestrationGetFullThreadDiffRpc,
  WsOrchestrationGetSidebarThreadCatalogRpc,
  WsOrchestrationGetStartupProjectCatalogRpc,
  WsOrchestrationSearchConversationMessagesRpc,
  WsOrchestrationGetProjectThreadSummariesRpc,
  WsOrchestrationGetSelectedThreadDetailRpc,
  WsOrchestrationGetThreadOwnershipRpc,
  WsOrchestrationGetTurnDiffRpc,
  WsOrchestrationReplayEventsRpc,
  WsSubscribeOrchestrationDomainEventsRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeTerminalEventsRpc,
  WsSubscribeThinkingActivityDeltasRpc,
} from "./rpc.stream";
import {
  WsCompleteVisibleBrowserCommandRpc,
  WsGetVisibleBrowserLeasesRpc,
  WsRevokeVisibleBrowserLeaseRpc,
  WsSubscribeVisibleBrowserCommandsRpc,
} from "./rpc.browser";

export { WS_METHODS };
import { WsServerOpencodeV2ThreadToolsSetupRpc } from "./rpc.opencodeV2ThreadToolsSetup";
import {
  WsServerGetDatabaseCompactionStatusRpc,
  WsServerPreviewDatabaseCompactionRpc,
  WsServerStartDatabaseCompactionRpc,
} from "./rpc.databaseCompaction";
export * from "./rpc.automation";
export * from "./rpc.browser";
export * from "./rpc.core";
export * from "./rpc.detailPaging";
export * from "./rpc.branchCopy";
export * from "./rpc.gitHistory";
export * from "./rpc.retention";
export * from "./rpc.stream";
export * from "./rpc.usage";
export * from "./rpc.subagents";
export * from "./rpc.workspace";

export { WsServerRetryTextGenerationRpc } from "./rpc.textGeneration";
import { WsServerRetryTextGenerationRpc } from "./rpc.textGeneration";
import {
  WsServerDecideBackendDrainConsentRpc,
  WsServerGetBackendDrainConsentRpc,
} from "./rpc.backendDrain";
import {
  WsServerDrainSshOwnerIdentifiedPanesRpc,
  WsServerGetSshOwnerAdmissionRpc,
} from "./rpc.sshOwnerAdmission";
import { WsComputerUseStopRpc, WsSubscribeComputerUseActivityRpc } from "./rpc.computerUse";
import { WsSubscribeSshConnectionStatesRpc } from "./rpc.sshConnectionState";
import { WsCopilotRuntimeRpc } from "./rpc.copilotRuntime";
import { WsServerPeerPairingRpc } from "./rpc.remotePeer";
import {
  WsServerGetProviderProvisioningStatusRpc,
  WsServerProvisionProviderRpc,
} from "./rpc.providerProvisioning";
import {
  WsServerClaimMetadataWarningsRpc,
  WsServerAcknowledgeMetadataWarningRpc,
} from "./rpc.metadataWarnings";

export const WsRpcGroup = RpcGroup.make(
  WsServerListRemoteBackendRelayProfilesRpc,
  WsServerOpenRemoteBackendRelayRpc,
  WsServerCloseRemoteBackendRelayRpc,
  WsServerSetupRemoteBackendRpc,
  WsServerGetRemoteBackendDetailsRpc,
  WsServerStopRemoteBackendRpc,
  WsServerConvertWorkspaceModeRpc,
  WsServerRequestRemoteRuntimeUpdateRpc,
  WsServerGetRemoteRuntimeUpdateStatusRpc,
  WsServerConsentRemoteRuntimeUpdateInterruptionRpc,
  WsServerCancelRemoteRuntimeUpdateRpc,
  WsCopilotRuntimeRpc,
  WsServerPeerPairingRpc,
  WsServerGetProviderProvisioningStatusRpc,
  WsServerProvisionProviderRpc,
  ...WsTransferRpcs,
  WsServerRetryTextGenerationRpc,
  WsServerGetBackendDrainConsentRpc,
  WsServerDecideBackendDrainConsentRpc,
  WsSubscribeSshConnectionStatesRpc,
  WsServerGetSshOwnerAdmissionRpc,
  WsServerDrainSshOwnerIdentifiedPanesRpc,
  WsServerClaimMetadataWarningsRpc,
  WsServerAcknowledgeMetadataWarningRpc,
  WsWorktreeOperationsRpc,
  WsWorktreeRecoverRpc,
  WsWorktreeListRpc,
  WsWorktreeCreateRpc,
  WsWorktreeDeleteRpc,
  WsWorktreeSelectRpc,
  WsServerOpencodeV2ThreadToolsSetupRpc,
  WsServerGetConfigRpc,
  WsServerPingRpc,
  WsServerReportWsConnectionDiagnosticsRpc,
  WsServerGetWsConnectionDiagnosticsRpc,
  WsServerRefreshProvidersRpc,
  WsServerActivateCliProxyRpc,
  WsServerVerifyExecutionTargetRpc,
  WsServerListSshConfigHostsRpc,
  WsServerSampleSshMonitorRpc,
  WsServerListConnectedSshMonitorsRpc,
  WsServerListRemoteFoldersRpc,
  WsServerProbeRemoteHostProvidersRpc,
  WsServerInstallRemoteAgentRpc,
  WsServerGetRemoteAgentManualInstallRpc,
  WsServerRemoveRemoteAgentRpc,
  WsServerConnectRemoteAgentRpc,
  WsServerGetRemoteAgentUpdateStatusRpc,
  WsServerRestartRemoteAgentRpc,
  WsServerGetRemoteAgentRestartStatusRpc,
  WsServerDisconnectExecutionTargetRpc,
  WsServerConnectExecutionTargetRpc,
  WsServerListDisconnectedExecutionTargetsRpc,
  WsServerUnlockSshKeyRpc,
  WsServerUnlockSshPasswordRpc,
  WsServerTrustSshHostRpc,
  WsServerSshKeyboardInteractiveRpc,
  WsServerApproveSshProxyCommandRpc,
  ...WsKeybindingsRpcs,
  WsServerGetSettingsRpc,
  WsServerUpdateSettingsRpc,
  WsServerPreviewThreadRetentionRpc,
  WsServerStartThreadRetentionRpc,
  WsServerGetThreadRetentionRunRpc,
  WsServerListThreadRetentionRunsRpc,
  WsServerSetThreadRetentionPolicyRpc,
  WsServerSetThreadPinnedRpc,
  WsServerReadDocumentUrlRpc,
  WsServerWriteHandoffDocumentRpc,
  WsServerExportThreadContextRpc,
  WsServerStartHandoffJobRpc,
  WsServerGetHandoffJobRpc,
  WsServerCreateMobileRemotePairingRpc,
  WsServerListMobileRemoteSessionsRpc,
  WsServerRevokeMobileRemoteSessionRpc,
  WsServerGetAutomationRpc,
  WsServerListAllAutomationsRpc,
  WsServerListAutomationsRpc,
  WsServerCreateAutomationRpc,
  WsServerCreateOwnedAutomationRpc,
  WsServerUpdateAutomationRpc,
  WsServerPauseAutomationRpc,
  WsServerResumeAutomationRpc,
  WsServerDeleteAutomationRpc,
  WsServerTriggerAutomationRpc,
  WsServerListAutomationRunsRpc,
  WsServerGetUsageSummaryRpc,
  WsServerRefreshUsageLimitsRpc,
  WsProviderStopSubagentRpc,
  WsProviderControlsRpc,
  WsComputerUseStopRpc,
  WsSubscribeComputerUseActivityRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsSearchFileContentsRpc,
  WsProjectsListDirectoryRpc,
  WsSubscribeProjectDirectoryChangesRpc,
  WsProjectsReadFilePreviewRpc,
  WsProjectsWriteFileRpc,
  ...WsProjectsWritePatchRpcs,
  WsProjectsEntryActionsRpc,
  WsProjectsCreateDirectoryRpc,
  WsProjectsDeleteEntryRpc,
  WsKanbanListRpc,
  WsKanbanGetRpc,
  WsKanbanCreateRpc,
  WsKanbanUpdateRpc,
  WsKanbanDeleteRpc,
  WsKanbanMoveRpc,
  WsKanbanReorderRpc,
  WsNotesListRpc,
  WsNotesGetRpc,
  WsNotesCreateRpc,
  WsNotesUpdateRpc,
  WsNotesDeleteRpc,
  WsTeachListProjectsRpc,
  WsShellOpenInEditorRpc,
  WsShellOpenInTerminalRpc,
  WsShellOpenPathRpc,
  WsSubscribeGitStatusRpc,
  WsGitPullRpc,
  WsGitRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsGitListBranchesRpc,
  WsGitListCommitsRpc,
  WsGitGetCommitDetailsRpc,
  WsGitGetCommitFileDiffRpc,
  WsGitReadWorkingTreeDiffRpc,
  WsGitCreateWorktreeRpc,
  WsGitRemoveWorktreeRpc,
  WsGitCreateBranchRpc,
  WsGitRenameBranchRpc,
  WsGitDeleteBranchRpc,
  WsGitCheckoutRpc,
  WsGitInitRpc,
  WsGitFetchRpc,
  WsGitDiscardChangesRpc,
  ...TerminalRpcs,
  WsSubscribeOrchestrationDomainEventsRpc,
  WsSubscribeThinkingActivityDeltasRpc,
  WsSubscribeTerminalEventsRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeVisibleBrowserCommandsRpc,
  WsCompleteVisibleBrowserCommandRpc,
  WsRevokeVisibleBrowserLeaseRpc,
  WsGetVisibleBrowserLeasesRpc,
  WsOrchestrationGetSidebarThreadCatalogRpc,
  WsOrchestrationGetStartupProjectCatalogRpc,
  WsOrchestrationSearchConversationMessagesRpc,
  WsSearchQueryRpc,
  WsOrchestrationGetProjectThreadSummariesRpc,
  WsOrchestrationGetOrganizationThreadSummariesRpc,
  WsOrganizationStatusRpc,
  WsOrganizationEngagementRpc,
  WsOrchestrationGetSelectedThreadDetailRpc,
  WsOrchestrationGetTurnActivitiesRpc,
  WsOrchestrationGetMessageTextChunkRpc,
  WsOrchestrationGetProjectWorktreePathsRpc,
  WsOrchestrationStartThreadBranchRpc,
  WsOrchestrationGetThreadBranchCopyRpc,
  WsOrchestrationGetThreadOwnershipRpc,
  WsOrchestrationGetCommandOutcomeRpc,
  WsOrchestrationDispatchCommandRpc,
  WsOrchestrationGetTurnDiffRpc,
  WsOrchestrationGetFullThreadDiffRpc,
  WsOrchestrationReplayEventsRpc,
  WsOrchestrationAcknowledgeDeliveryRpc,
  WsOrchestrationAcknowledgeDeliveryBaselineRpc,
  WsServerGetDatabaseCompactionStatusRpc,
  WsServerPreviewDatabaseCompactionRpc,
  WsServerStartDatabaseCompactionRpc,
);
