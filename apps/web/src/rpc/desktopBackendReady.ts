import type { DesktopBackendStartupState } from "@bigbud/contracts/server/ipc.desktop.ts";
import type { DesktopBridge } from "@bigbud/contracts/server/ipc.ts";

type DesktopBackendReadyBridge = Pick<
  DesktopBridge,
  "getBackendStartupState" | "onBackendStartupState"
>;

const noop = () => undefined;

function isReady(state: DesktopBackendStartupState): boolean {
  return state.status === "ready";
}

export class DesktopBackendStartupError extends Error {
  readonly _tag = "DesktopBackendStartupError";

  constructor(readonly state: DesktopBackendStartupState) {
    super(`Desktop backend startup failed (${state.failureReason ?? "unknown"}).`);
    this.name = "DesktopBackendStartupError";
  }
}

/**
 * The desktop bridge publishes its WebSocket URL before the backend starts so
 * startup UI can render immediately. Wait for the backend's fd4 readiness
 * signal before every socket upgrade, including retries during a restart.
 */
export function waitForDesktopBackendReady(
  bridge: DesktopBackendReadyBridge | undefined = typeof window === "undefined"
    ? undefined
    : window.desktopBridge,
  signal?: AbortSignal,
  options?: { readonly waitForRestart?: boolean; readonly onReady?: (generation: number) => void },
): Promise<void> {
  if (!bridge?.getBackendStartupState || !bridge.onBackendStartupState) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let receivedUpdate = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    let abort = noop;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(retry);
      unsubscribe?.();
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    abort = () => {
      const error = new Error("Desktop backend readiness wait was cancelled.");
      error.name = "AbortError";
      finish(error);
    };
    const applyState = (state: DesktopBackendStartupState) => {
      if (settled) return;
      if (isReady(state)) {
        finish();
        options?.onReady?.(state.generation);
      } else if (state.status === "failed" && !options?.waitForRestart) {
        finish(new DesktopBackendStartupError(state));
      }
    };
    unsubscribe = bridge.onBackendStartupState((state) => {
      receivedUpdate = true;
      applyState(state);
    });
    // A bridge may synchronously replay its current state while subscribing.
    if (settled) {
      unsubscribe();
      return;
    }
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    // A restart may already be ready, with no further broadcast to wake us if
    // invoke failed. Retry only the failed snapshot, never a successful denial.
    let delay = 250;
    const read = async () => {
      if (settled || receivedUpdate) return;
      try {
        const state = await bridge.getBackendStartupState();
        if (!receivedUpdate) applyState(state);
      } catch {
        if (!settled && !receivedUpdate && options?.waitForRestart) {
          retry = setTimeout(() => void read(), delay);
          delay = Math.min(delay * 2, 5000);
        }
      }
    };
    void read();
  });
}
