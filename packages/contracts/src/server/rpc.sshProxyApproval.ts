import * as Rpc from "effect/unstable/rpc/Rpc";

import { WS_METHODS } from "../constants/websocket.constant";
import {
  ServerApproveSshProxyCommandError,
  ServerApproveSshProxyCommandInput,
  ServerApproveSshProxyCommandResult,
} from "./server.sshProxyApproval";

export const WsServerApproveSshProxyCommandRpc = Rpc.make(WS_METHODS.serverApproveSshProxyCommand, {
  payload: ServerApproveSshProxyCommandInput,
  success: ServerApproveSshProxyCommandResult,
  error: ServerApproveSshProxyCommandError,
});
