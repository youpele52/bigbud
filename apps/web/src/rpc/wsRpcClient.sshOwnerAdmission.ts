import { SSH_CONNECTION_STATE_WS_METHODS } from "@bigbud/contracts/server/server.sshConnectionState";
import { SSH_OWNER_ADMISSION_WS_METHODS } from "@bigbud/contracts/server/sshOwnerAdmission.ts";

import type { RpcStreamMethod, RpcUnaryMethod } from "./wsRpcClient.types";
import type { WsTransport } from "./wsTransport";

export interface SshOwnerAdmissionRpcMethods {
  readonly getSshOwnerAdmission: RpcUnaryMethod<typeof SSH_OWNER_ADMISSION_WS_METHODS.get>;
  readonly drainSshOwnerIdentifiedPanes: RpcUnaryMethod<
    typeof SSH_OWNER_ADMISSION_WS_METHODS.drain
  >;
  /** One connection state per SSH host: the current states, then each change. */
  readonly subscribeSshConnectionStates: RpcStreamMethod<
    typeof SSH_CONNECTION_STATE_WS_METHODS.subscribe
  >;
}

export function createSshOwnerAdmissionRpcMethods(
  transport: WsTransport,
): SshOwnerAdmissionRpcMethods {
  return {
    getSshOwnerAdmission: () =>
      transport.request((client) => client[SSH_OWNER_ADMISSION_WS_METHODS.get](undefined)),
    drainSshOwnerIdentifiedPanes: () =>
      transport.request((client) => client[SSH_OWNER_ADMISSION_WS_METHODS.drain](undefined)),
    subscribeSshConnectionStates: (listener, options) =>
      transport.subscribe(
        (client) => client[SSH_CONNECTION_STATE_WS_METHODS.subscribe]({}),
        listener,
        options,
      ),
  };
}
