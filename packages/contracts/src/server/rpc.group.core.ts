import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Warnings from "./rpc.metadataWarnings";
import {
  WsServerListRemoteBackendRelayProfilesRpc,
  WsServerOpenRemoteBackendRelayRpc,
  WsServerCloseRemoteBackendRelayRpc,
} from "./rpc.remoteBackendRelay";
import { WsServerSetupRemoteBackendRpc } from "./rpc.remoteBackendDeployment";
import {
  WsServerGetRemoteBackendDetailsRpc,
  WsServerStopRemoteBackendRpc,
  WsServerConvertWorkspaceModeRpc,
} from "./rpc.remoteBackendManagement";
import {
  WsServerRequestRemoteRuntimeUpdateRpc,
  WsServerGetRemoteRuntimeUpdateStatusRpc,
  WsServerConsentRemoteRuntimeUpdateInterruptionRpc,
  WsServerCancelRemoteRuntimeUpdateRpc,
} from "./rpc.remoteBackendUpdate";
import { WsCopilotRuntimeRpc } from "./rpc.copilotRuntime";
import { WsServerPeerPairingRpc } from "./rpc.remotePeer";
import {
  WsServerGetProviderProvisioningStatusRpc,
  WsServerProvisionProviderRpc,
} from "./rpc.providerProvisioning";
import { WsTransferRpcs } from "../transfer/transfer.rpc.group";
import { WsServerRetryTextGenerationRpc } from "./rpc.textGeneration";
import {
  WsServerGetBackendDrainConsentRpc,
  WsServerDecideBackendDrainConsentRpc,
} from "./rpc.backendDrain";
import { WsSubscribeSshConnectionStatesRpc } from "./rpc.sshConnectionState";
import { WsSubscribeMomentsRpc } from "./rpc.moments";
import {
  WsServerGetSshOwnerAdmissionRpc,
  WsServerDrainSshOwnerIdentifiedPanesRpc,
} from "./rpc.sshOwnerAdmission";
import {
  WsWorktreeOperationsRpc,
  WsWorktreeRecoverRpc,
  WsWorktreeListRpc,
  WsWorktreeCreateRpc,
  WsWorktreeDeleteRpc,
  WsWorktreeSelectRpc,
} from "./rpc.worktrees";
import { WsServerOpencodeV2ThreadToolsSetupRpc } from "./rpc.opencodeV2ThreadToolsSetup";
import {
  WsServerGetConfigRpc,
  WsServerPingRpc,
  WsServerRefreshProvidersRpc,
  WsServerActivateCliProxyRpc,
  WsServerVerifyExecutionTargetRpc,
  WsServerInstallRemoteAgentRpc,
  WsServerConnectRemoteAgentRpc,
  WsServerUnlockSshKeyRpc,
  WsServerUnlockSshPasswordRpc,
  WsServerGetSettingsRpc,
  WsServerUpdateSettingsRpc,
  WsServerSetThreadPinnedRpc,
  WsServerReadDocumentUrlRpc,
  WsServerWriteHandoffDocumentRpc,
  WsServerExportThreadContextRpc,
  WsServerStartHandoffJobRpc,
  WsServerGetHandoffJobRpc,
  WsServerCreateMobileRemotePairingRpc,
  WsServerListMobileRemoteSessionsRpc,
  WsServerRevokeMobileRemoteSessionRpc,
} from "./rpc.core";
import {
  WsServerReportWsConnectionDiagnosticsRpc,
  WsServerGetWsConnectionDiagnosticsRpc,
} from "./rpc.connectionDiagnostics";
import { WsServerListSshConfigHostsRpc } from "./rpc.sshConfig";
import { WsServerSampleSshMonitorRpc, WsServerListConnectedSshMonitorsRpc } from "./rpc.sshMonitor";
import { WsServerListRemoteFoldersRpc } from "./rpc.remoteFolders";
import { WsServerProbeRemoteHostProvidersRpc } from "./rpc.remoteHostProviders";
import {
  WsServerGetRemoteAgentManualInstallRpc,
  WsServerSetupTerminalHelperRpc,
  WsServerRemoveRemoteAgentRpc,
  WsServerGetRemoteAgentUpdateStatusRpc,
  WsServerRestartRemoteAgentRpc,
  WsServerGetRemoteAgentRestartStatusRpc,
  WsServerDisconnectExecutionTargetRpc,
  WsServerConnectExecutionTargetRpc,
  WsServerListDisconnectedExecutionTargetsRpc,
} from "./rpc.remoteAgent";
import { WsServerTrustSshHostRpc } from "./rpc.sshHostTrust";
import { WsServerSshKeyboardInteractiveRpc } from "./rpc.sshKeyboardInteractive";
import { WsServerApproveSshProxyCommandRpc } from "./rpc.sshProxyApproval";
import { WsKeybindingsRpcs } from "./rpc.keybindings";
import {
  WsServerPreviewThreadRetentionRpc,
  WsServerStartThreadRetentionRpc,
  WsServerGetThreadRetentionRunRpc,
  WsServerListThreadRetentionRunsRpc,
  WsServerSetThreadRetentionPolicyRpc,
} from "./rpc.retention";
import {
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
} from "./rpc.automation";
import { WsServerGetUsageSummaryRpc, WsServerRefreshUsageLimitsRpc } from "./rpc.usage";

export const WsRpcGroupCore = RpcGroup.make(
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
  WsSubscribeMomentsRpc,
  WsServerGetSshOwnerAdmissionRpc,
  WsServerDrainSshOwnerIdentifiedPanesRpc,
  Warnings.WsServerClaimMetadataWarningsRpc,
  Warnings.WsServerAcknowledgeMetadataWarningRpc,
  Warnings.WsServerClaimTextGenerationFallbacksRpc,
  Warnings.WsServerGetRecentSuccessfulModelRpc,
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
  WsServerSetupTerminalHelperRpc,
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
);
