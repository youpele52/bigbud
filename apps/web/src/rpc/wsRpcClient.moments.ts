import { MOMENTS_WS_METHODS } from "@bigbud/contracts/server/rpc.moments";
import * as Stream from "effect/Stream";

import { isOptionalWsRpcUnsupported } from "./protocol.optionalRpc";
import type { RpcStreamMethod } from "./wsRpcClient.types";
import type { WsTransport } from "./wsTransport";

export interface MomentsRpcMethods {
  /** The server's resolved moments pool: the current pool, then each change. */
  readonly subscribeMoments: RpcStreamMethod<typeof MOMENTS_WS_METHODS.subscribe>;
}

export function createMomentsRpcMethods(transport: WsTransport): MomentsRpcMethods {
  return {
    subscribeMoments: (listener, options) =>
      transport.subscribe(
        // An older server without moments failed the first attempt; never ask it again.
        (client) =>
          isOptionalWsRpcUnsupported(MOMENTS_WS_METHODS.subscribe)
            ? Stream.never
            : client[MOMENTS_WS_METHODS.subscribe]({}),
        listener,
        options,
      ),
  };
}
