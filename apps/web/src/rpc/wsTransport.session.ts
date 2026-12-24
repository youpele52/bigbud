import { Effect, Exit, ManagedRuntime, Scope } from "effect";
import { bindDesktopSession, type WsTransportScope } from "./wsTransport.scope";
import type { RpcClient } from "effect/rpc";

import {
  createWsRpcProtocolLayer,
  makeWsRpcProtocolClient,
  type WsConnectionControls,
  type WsProtocolLifecycleHandlers,
  type WsRpcProtocolClient,
} from "./protocol";

export interface TransportSession {
  readonly clientPromise: Promise<WsRpcProtocolClient>;
  readonly closeScope: () => Promise<void>;
  readonly readinessController: AbortController;
  readonly runtime: ManagedRuntime.ManagedRuntime<RpcClient.Protocol, never>;
}

/** Owns the shared RPC client and physical protocol scope for one transport generation. */
export function createWsTransportSession(
  url: string | undefined,
  lifecycle: WsProtocolLifecycleHandlers,
  controls: WsConnectionControls,
  scope: WsTransportScope,
  retire: () => void,
): TransportSession {
  const readinessController = new AbortController();
  const sessionScope = bindDesktopSession(scope, url, readinessController.signal, retire);
  const runtime = ManagedRuntime.make(
    createWsRpcProtocolLayer(url, lifecycle, controls, sessionScope),
  );
  const clientScope = Effect.runSync(Scope.make());
  // The protocol gates each socket attempt on desktop readiness. Keep client
  // creation cancellable too, so closing this session cannot start a late runtime.
  const clientPromise = Promise.resolve().then(() => {
    if (readinessController.signal.aborted) {
      throw new Error("WebSocket transport session closed before client creation.");
    }
    return runtime.runPromise(Scope.provide(clientScope)(makeWsRpcProtocolClient));
  });
  void clientPromise.catch(() => undefined);
  return {
    runtime,
    closeScope: () => Effect.runPromise(Scope.close(clientScope, Exit.void)),
    readinessController,
    clientPromise,
  };
}

export function closeWsTransportSession(session: TransportSession): Promise<void> {
  session.readinessController.abort();
  return session.closeScope().finally(() => session.runtime.dispose());
}
