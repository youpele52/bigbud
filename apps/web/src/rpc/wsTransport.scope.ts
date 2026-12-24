import { resolveServerUrl } from "../lib/utils";
import { waitForDesktopBackendReady } from "./desktopBackendReady";
import {
  acknowledgeRpcRequest,
  clearAllTrackedRpcRequests,
  type RpcRequestId,
  trackRpcRequestSent,
} from "./requestLatencyState";
import { markWsInboundActivity } from "./wsActivity";
import {
  getWsConnectionStatus,
  recordWsConnectionAttempt,
  recordWsConnectionClosed,
  recordWsConnectionErrored,
  recordWsConnectionOpened,
  recordWsProtocolRecovery,
  recordWsReconnectScheduled,
} from "./wsConnectionState";

/** An explicit backend owner supplies every observer and its own readiness/URL resolver.
 * In particular, an explicit scope never falls back to the local desktop bridge or atoms. */
export interface WsTransportScope {
  readonly resolveUrl: (url: string | undefined, signal: AbortSignal) => Promise<string>;
  readonly reconnectAttempt: () => number;
  readonly onAttempt: (url: string) => void;
  readonly onOpen: () => void;
  readonly onError: (message: string) => void;
  readonly onClose: (details: { readonly code: number; readonly reason: string }) => void;
  readonly recordReconnectScheduled: (delayMs: number) => void;
  readonly recordProtocolRecovery: () => void;
  readonly trackRpcRequestSent: (requestId: RpcRequestId, tag: string) => void;
  readonly acknowledgeRpcRequest: (requestId: RpcRequestId) => void;
  readonly clearAllTrackedRpcRequests: () => void;
  readonly markWsInboundActivity: () => void;
  readonly dispose: () => void;
}

function localUrl(url?: string) {
  return resolveServerUrl({
    url,
    protocol: window.location.protocol === "https:" ? "wss" : "ws",
    pathname: "/ws",
  });
}

/** A retry can reuse a socket protocol only within one desktop backend generation.
 * Keep watching after readiness: Chromium may not have closed the old socket yet. */
export function bindDesktopSession(
  scope: WsTransportScope,
  url: string | undefined,
  session: AbortSignal,
  retire: () => void,
): WsTransportScope {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (
    url !== undefined ||
    scope.resolveUrl !== localWsTransportScope.resolveUrl ||
    !bridge?.onBackendStartupState ||
    !bridge.getBackendStartupState
  )
    return scope;
  let pinned: number | undefined;
  const onReady = (generation: number) => {
    if (session.aborted) return;
    if (pinned !== undefined) {
      if (pinned !== generation) retire();
      return;
    }
    pinned = generation;
    const stop = bridge.onBackendStartupState((state) => {
      if (
        state.generation > generation ||
        (state.generation === generation && state.status !== "ready")
      )
        retire();
    });
    if (session.aborted) stop();
    else session.addEventListener("abort", stop, { once: true });
  };
  return {
    ...scope,
    resolveUrl: async (_, signal) => {
      await waitForDesktopBackendReady(bridge, signal, { waitForRestart: true, onReady });
      session.throwIfAborted();
      signal.throwIfAborted();
      return localUrl();
    },
  };
}

/** Compatibility scope for the existing single local backend. */
export const localWsTransportScope: WsTransportScope = {
  resolveUrl: async (url, signal) => {
    await waitForDesktopBackendReady(undefined, signal, { waitForRestart: true });
    return localUrl(url);
  },
  reconnectAttempt: () => getWsConnectionStatus().reconnectAttemptCount,
  onAttempt: recordWsConnectionAttempt,
  onOpen: recordWsConnectionOpened,
  onError: (message) => {
    clearAllTrackedRpcRequests();
    recordWsConnectionErrored(message);
  },
  onClose: (details) => {
    clearAllTrackedRpcRequests();
    recordWsConnectionClosed(details);
  },
  recordReconnectScheduled: recordWsReconnectScheduled,
  recordProtocolRecovery: recordWsProtocolRecovery,
  trackRpcRequestSent,
  acknowledgeRpcRequest,
  clearAllTrackedRpcRequests,
  markWsInboundActivity,
  dispose: () => {},
};
