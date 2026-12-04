import * as Rpc from "effect/unstable/rpc/Rpc";

import { WS_METHODS } from "../constants/websocket.constant";
import {
  ServerProbeRemoteHostProvidersError,
  ServerProbeRemoteHostProvidersInput,
  ServerProbeRemoteHostProvidersResult,
} from "./server.remoteHostProviders";

export const WsServerProbeRemoteHostProvidersRpc = Rpc.make(
  WS_METHODS.serverProbeRemoteHostProviders,
  {
    payload: ServerProbeRemoteHostProvidersInput,
    success: ServerProbeRemoteHostProvidersResult,
    error: ServerProbeRemoteHostProvidersError,
  },
);
