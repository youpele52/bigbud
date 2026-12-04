import type { RemoteBackendRelayNativeApi } from "@bigbud/contracts/server/remoteBackendRelay.ts";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import {
  createRemoteBackendDeploymentRpcMethods,
  type RemoteBackendDeploymentRpcMethods,
} from "./wsRpcClient.remoteBackendDeployment";
import type { WsTransport } from "./wsTransport";

/** Caller retains its request nonce across retry/cancel; no remote secret reaches the renderer.
 * Deployment (`setupRemoteBackend`) is composed here so every laptop-side backend method sits
 * together. */
export function createRemoteBackendRelayRpcMethods(
  transport: WsTransport,
): RemoteBackendRelayNativeApi & RemoteBackendDeploymentRpcMethods {
  return {
    ...createRemoteBackendDeploymentRpcMethods(transport),
    listRemoteBackendRelayProfiles: () =>
      transport.request((client) => client[WS_METHODS.serverListRemoteBackendRelayProfiles]({})),
    openRemoteBackendRelay: (input) =>
      transport.request((client) => client[WS_METHODS.serverOpenRemoteBackendRelay](input)),
    closeRemoteBackendRelay: (input) =>
      transport.request((client) => client[WS_METHODS.serverCloseRemoteBackendRelay](input)),
  };
}
