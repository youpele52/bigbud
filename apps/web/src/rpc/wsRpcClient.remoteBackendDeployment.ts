import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";

import type { RpcUnaryMethod } from "./wsRpcClient.types";
import type { WsTransport } from "./wsTransport";

/** Laptop-driven remote backend setup (WP-3A). Only the authenticated local backend deploys; a
 * bound remote-backend window or a mobile client is answered `unavailable` server-side. The call
 * can take minutes, so callers keep one `requestId` per user action and reuse it on retry.
 * Details and stop are laptop-only too; workspace-mode conversion runs on the backend that holds
 * the folder's mode. */
export interface RemoteBackendDeploymentRpcMethods {
  readonly setupRemoteBackend: RpcUnaryMethod<typeof WS_METHODS.serverSetupRemoteBackend>;
  readonly getRemoteBackendDetails: RpcUnaryMethod<typeof WS_METHODS.serverGetRemoteBackendDetails>;
  readonly stopRemoteBackend: RpcUnaryMethod<typeof WS_METHODS.serverStopRemoteBackend>;
  readonly convertWorkspaceMode: RpcUnaryMethod<typeof WS_METHODS.serverConvertWorkspaceMode>;
}

export function createRemoteBackendDeploymentRpcMethods(
  transport: WsTransport,
): RemoteBackendDeploymentRpcMethods {
  return {
    setupRemoteBackend: (input) =>
      transport.request((client) => client[WS_METHODS.serverSetupRemoteBackend](input)),
    getRemoteBackendDetails: (input) =>
      transport.request((client) => client[WS_METHODS.serverGetRemoteBackendDetails](input)),
    stopRemoteBackend: (input) =>
      transport.request((client) => client[WS_METHODS.serverStopRemoteBackend](input)),
    convertWorkspaceMode: (input) =>
      transport.request((client) => client[WS_METHODS.serverConvertWorkspaceMode](input)),
  };
}
