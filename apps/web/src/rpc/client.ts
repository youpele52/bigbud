import { WsRpcGroup } from "@bigbud/contracts";
import { Effect, Layer, ManagedRuntime } from "effect";
import { AtomRpc } from "effect/reactivity";
import { RpcClient } from "effect/rpc";
import { nextRpcRequestId } from "@bigbud/shared/rpcRequestIds";

import { createWsRpcProtocolLayer } from "./protocol";

// Name the base type so declaration emit need not inline every RPC and attachment schema.
const WsRpcBase: AtomRpc.AtomRpcClient<
  WsRpcAtomClient,
  "WsRpcAtomClient",
  import("effect/rpc/RpcGroup").Rpcs<typeof WsRpcGroup>
> = AtomRpc.Service<WsRpcAtomClient>()("WsRpcAtomClient", {
  group: WsRpcGroup,
  protocol: Layer.suspend(() => createWsRpcProtocolLayer()),
  generateRequestId: nextRpcRequestId,
});
export class WsRpcAtomClient extends WsRpcBase {}

// Effect 4.2 keeps AtomRpc's layer private; rebuild the same one for imperative callers.
const wsRpcAtomClientLayer = Layer.effect(
  WsRpcAtomClient,
  RpcClient.make(WsRpcGroup, { flatten: true, generateRequestId: nextRpcRequestId }),
).pipe(Layer.provide(Layer.suspend(() => Layer.orDie(createWsRpcProtocolLayer()))));

let sharedRuntime: ManagedRuntime.ManagedRuntime<WsRpcAtomClient, never> | null = null;

function getRuntime() {
  if (sharedRuntime !== null) {
    return sharedRuntime;
  }

  sharedRuntime = ManagedRuntime.make(wsRpcAtomClientLayer);
  return sharedRuntime;
}

export function runRpc<TSuccess, TError = never>(
  execute: (client: typeof WsRpcAtomClient.Service) => Effect.Effect<TSuccess, TError, never>,
): Promise<TSuccess> {
  return getRuntime().runPromise(WsRpcAtomClient.use(execute));
}

export async function __resetWsRpcAtomClientForTests() {
  const runtime = sharedRuntime;
  sharedRuntime = null;
  await runtime?.dispose();
}
