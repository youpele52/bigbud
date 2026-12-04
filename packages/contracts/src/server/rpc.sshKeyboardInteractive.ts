import * as Rpc from "effect/unstable/rpc/Rpc";

import { WS_METHODS } from "../constants/websocket.constant";
import {
  ServerSshKeyboardInteractiveError,
  ServerSshKeyboardInteractiveInput,
  ServerSshKeyboardInteractiveResult,
} from "./server.sshKeyboardInteractive";

export const WsServerSshKeyboardInteractiveRpc = Rpc.make(WS_METHODS.serverSshKeyboardInteractive, {
  payload: ServerSshKeyboardInteractiveInput,
  success: ServerSshKeyboardInteractiveResult,
  error: ServerSshKeyboardInteractiveError,
});
