import type { WS_METHODS } from "@bigbud/contracts";

import type { RpcUnaryMethod } from "./wsRpcClient.types";

/** Remote workspace setup: target check, SSH config hosts, folders and provider availability. */
export interface RemoteSetupRpcMethods {
  readonly verifyExecutionTarget: RpcUnaryMethod<typeof WS_METHODS.serverVerifyExecutionTarget>;
  readonly listSshConfigHosts: RpcUnaryMethod<typeof WS_METHODS.serverListSshConfigHosts>;
  readonly listRemoteFolders: RpcUnaryMethod<typeof WS_METHODS.serverListRemoteFolders>;
  readonly probeRemoteHostProviders: RpcUnaryMethod<
    typeof WS_METHODS.serverProbeRemoteHostProviders
  >;
}
