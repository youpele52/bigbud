import {
  ServerProbeRemoteHostProvidersError,
  type ServerProbeRemoteHostProvidersInput,
  type ServerProbeRemoteHostProvidersResult,
} from "@bigbud/contracts/server/server.remoteHostProviders.ts";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import * as Effect from "effect/Effect";

import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import { probeRemoteHostProviders } from "../ssh/sshOwnerProductionProviderProbe.ts";

/** "On the remote host" provider availability for the remote workspace dialog; read-only. */
export const probeRemoteHostProvidersEffect = Effect.fn("probeRemoteHostProvidersEffect")(
  function* (
    input: ServerProbeRemoteHostProvidersInput,
    run: (
      input: ServerProbeRemoteHostProvidersInput,
    ) => Promise<ServerProbeRemoteHostProvidersResult> = probeRemoteHostProviders,
  ) {
    return yield* Effect.tryPromise({
      try: () => run(input),
      catch: (cause) =>
        new ServerProbeRemoteHostProvidersError({
          message:
            cause instanceof Error && cause.message.trim()
              ? cause.message.trim()
              : "Failed to check providers on the remote host.",
          cause,
        }),
    });
  },
);

export const makeWsRpcRemoteHostProvidersHandlers = () => ({
  [WS_METHODS.serverProbeRemoteHostProviders]: (input: ServerProbeRemoteHostProvidersInput) =>
    observeRpcEffect(
      WS_METHODS.serverProbeRemoteHostProviders,
      probeRemoteHostProvidersEffect(input),
      { "rpc.aggregate": "server" },
    ),
});
