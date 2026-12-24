import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import type {
  ServerGetRemoteAgentRestartStatusInput,
  ServerRestartRemoteAgentInput,
  ServerRestartRemoteAgentResult,
} from "@bigbud/contracts/server/server.remoteRestart";
import type { RpcUnaryMethod, RpcUnaryNoArgMethod } from "./wsRpcClient.types";

/** Remote service restart and user-initiated SSH connection controls. */
export interface WsRpcRemoteAgentMethods {
  readonly setupTerminalHelper: RpcUnaryMethod<typeof WS_METHODS.serverSetupTerminalHelper>;
  /** Version-pinned remote command that stages the agent for a later Finish install. */
  readonly getRemoteAgentManualInstall: RpcUnaryMethod<
    typeof WS_METHODS.serverGetRemoteAgentManualInstall
  >;
  /** Deletes `~/.bigbud/agent` when no live work uses it, then disconnects the host. */
  readonly removeRemoteAgent: RpcUnaryMethod<typeof WS_METHODS.serverRemoveRemoteAgent>;
  readonly restartRemoteAgent: (
    input: ServerRestartRemoteAgentInput,
  ) => Promise<ServerRestartRemoteAgentResult>;
  readonly getRemoteAgentRestartStatus: (
    input: ServerGetRemoteAgentRestartStatusInput,
  ) => Promise<ServerRestartRemoteAgentResult>;
  readonly disconnectExecutionTarget: RpcUnaryMethod<
    typeof WS_METHODS.serverDisconnectExecutionTarget
  >;
  readonly connectExecutionTarget: RpcUnaryMethod<typeof WS_METHODS.serverConnectExecutionTarget>;
  readonly listDisconnectedExecutionTargets: RpcUnaryNoArgMethod<
    typeof WS_METHODS.serverListDisconnectedExecutionTargets
  >;
}
