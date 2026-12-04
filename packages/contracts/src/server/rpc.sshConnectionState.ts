import * as Schema from "effect/Schema";
import * as Rpc from "effect/unstable/rpc/Rpc";

import {
  SSH_CONNECTION_STATE_WS_METHODS,
  SshConnectionStateEvent,
} from "./server.sshConnectionState";

/** Emits every known host's current state first, then each change. */
export const WsSubscribeSshConnectionStatesRpc = Rpc.make(
  SSH_CONNECTION_STATE_WS_METHODS.subscribe,
  { payload: Schema.Struct({}), success: SshConnectionStateEvent, stream: true },
);
