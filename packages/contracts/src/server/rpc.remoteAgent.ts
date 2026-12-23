import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Rpc from "effect/rpc/Rpc";

import { WS_METHODS } from "../constants/websocket.constant";
import {
  ServerGetRemoteAgentManualInstallInput,
  ServerGetRemoteAgentManualInstallResult,
  ServerSetupTerminalHelperInput,
  ServerSetupTerminalHelperResult,
  ServerRemoveRemoteAgentInput,
  ServerRemoveRemoteAgentResult,
} from "./server.remoteAgentInstall";
import {
  ServerInstallRemoteAgentError,
  ServerGetRemoteAgentUpdateStatusError,
  ServerGetRemoteAgentUpdateStatusInput,
  ServerRemoteAgentUpdateStatus,
} from "./server";
import {
  ServerRestartRemoteAgentError,
  ServerRestartRemoteAgentInput,
  ServerRestartRemoteAgentResult,
  ServerGetRemoteAgentRestartStatusInput,
} from "./server.remoteRestart";
import {
  ServerListDisconnectedExecutionTargetsInput,
  ServerListDisconnectedExecutionTargetsResult,
  ServerRemoteConnectionError,
  ServerRemoteConnectionInput,
  ServerRemoteConnectionResult,
} from "./server.remoteConnection";

export class TerminalHelperSetupAuthority extends RpcMiddleware.Service<TerminalHelperSetupAuthority>()(
  "bigbud/server/TerminalHelperSetupAuthority",
  { error: ServerInstallRemoteAgentError },
) {}

export const WsServerSetupTerminalHelperRpc = Rpc.make(WS_METHODS.serverSetupTerminalHelper, {
  payload: ServerSetupTerminalHelperInput,
  success: ServerSetupTerminalHelperResult,
  error: ServerInstallRemoteAgentError,
}).middleware(TerminalHelperSetupAuthority);

export const WsServerRestartRemoteAgentRpc = Rpc.make(WS_METHODS.serverRestartRemoteAgent, {
  payload: ServerRestartRemoteAgentInput,
  success: ServerRestartRemoteAgentResult,
  error: ServerRestartRemoteAgentError,
});

export const WsServerGetRemoteAgentRestartStatusRpc = Rpc.make(
  WS_METHODS.serverGetRemoteAgentRestartStatus,
  {
    payload: ServerGetRemoteAgentRestartStatusInput,
    success: ServerRestartRemoteAgentResult,
    error: ServerRestartRemoteAgentError,
  },
);

export const WsServerGetRemoteAgentUpdateStatusRpc = Rpc.make(
  WS_METHODS.serverGetRemoteAgentUpdateStatus,
  {
    payload: ServerGetRemoteAgentUpdateStatusInput,
    success: ServerRemoteAgentUpdateStatus,
    error: ServerGetRemoteAgentUpdateStatusError,
  },
);

export const WsServerDisconnectExecutionTargetRpc = Rpc.make(
  WS_METHODS.serverDisconnectExecutionTarget,
  {
    payload: ServerRemoteConnectionInput,
    success: ServerRemoteConnectionResult,
    error: ServerRemoteConnectionError,
  },
);

export const WsServerConnectExecutionTargetRpc = Rpc.make(WS_METHODS.serverConnectExecutionTarget, {
  payload: ServerRemoteConnectionInput,
  success: ServerRemoteConnectionResult,
  error: ServerRemoteConnectionError,
});

export const WsServerListDisconnectedExecutionTargetsRpc = Rpc.make(
  WS_METHODS.serverListDisconnectedExecutionTargets,
  {
    payload: ServerListDisconnectedExecutionTargetsInput,
    success: ServerListDisconnectedExecutionTargetsResult,
    error: ServerRemoteConnectionError,
  },
);

export const WsServerGetRemoteAgentManualInstallRpc = Rpc.make(
  WS_METHODS.serverGetRemoteAgentManualInstall,
  {
    payload: ServerGetRemoteAgentManualInstallInput,
    success: ServerGetRemoteAgentManualInstallResult,
    error: ServerInstallRemoteAgentError,
  },
);

/** Blocked and failed removals are results, so the app can list blockers without parsing errors. */
export const WsServerRemoveRemoteAgentRpc = Rpc.make(WS_METHODS.serverRemoveRemoteAgent, {
  payload: ServerRemoveRemoteAgentInput,
  success: ServerRemoveRemoteAgentResult,
  error: ServerInstallRemoteAgentError,
});
