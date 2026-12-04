import { existsSync } from "node:fs";

import type { OrchestrationDeliveryRoute } from "@bigbud/contracts/orchestration/orchestration.delivery.ts";

export const DESKTOP_SUPERVISOR_RESTART_ATTEMPTS = 3;
export const DESKTOP_SUPERVISOR_RESTART_WINDOW_MS = 15_000;
export const DESKTOP_SUPERVISOR_HEARTBEAT_MS = 5_000;
export const DESKTOP_SUPERVISOR_INPUT_CAPACITY = 2_000;
export const DESKTOP_SUPERVISOR_OUTPUT_CAPACITY = 32;
export const DESKTOP_SUPERVISOR_REPLAY_BUFFER_CAPACITY = 4_000;

export interface DesktopSupervisorReplayBudget {
  /** Events read per replay page; each page is one bounded SQLite read. */
  readonly pageLimit: number;
  /** Most events a reconnect replays before a projection baseline is requested instead. */
  readonly maxEvents: number;
}

/**
 * Replay budget per delivery route. On the supervisor route every replayed batch takes a round
 * trip through the supervisor process and the renderer, so it keeps the original 4 000-event
 * budget. The direct and fallback routes deliver from the server process itself, so they catch up
 * from a longer gap before falling back to a full baseline.
 */
export const DESKTOP_SUPERVISOR_REPLAY_BUDGETS: Readonly<
  Record<OrchestrationDeliveryRoute, DesktopSupervisorReplayBudget>
> = {
  supervisor: { pageLimit: 1_000, maxEvents: DESKTOP_SUPERVISOR_REPLAY_BUFFER_CAPACITY },
  "direct-unmanaged": { pageLimit: 2_000, maxEvents: 12_000 },
  "fallback-fenced": { pageLimit: 2_000, maxEvents: 12_000 },
};
// Matches the Rust supervisor's negotiated in-flight event limit. A caught-up
// consumer still receives a single event immediately; queued bursts are
// drained into one acknowledgement round trip.
export const DESKTOP_SUPERVISOR_BATCH_EVENT_CAPACITY = 256;
export const DESKTOP_SUPERVISOR_BATCH_PAYLOAD_CAPACITY_BYTES = 512 * 1024;
export const DESKTOP_SUPERVISOR_APPLICATION_ACK_TIMEOUT_MS = 15_000;
export const DESKTOP_SUPERVISOR_BASELINE_ACK_TIMEOUT_MS = 65_000;
// Detached generation fences use logical LRU eviction at this hard capacity.
// They intentionally have no wall-clock TTL, so behavior is independent of clock changes.
export const DESKTOP_SUPERVISOR_DETACHED_GENERATION_TOMBSTONE_CAPACITY = 1_024;
export const DESKTOP_SUPERVISOR_ACTIVE_SESSION_LIMIT = 32;

export type DesktopSupervisorRuntimeConfig =
  | { readonly mode: "direct-unmanaged"; readonly reasonCode: "standalone" | "disabled" }
  | {
      readonly mode: "fallback-fenced";
      readonly reasonCode: "binary_missing" | "binary_invalid";
    }
  | { readonly mode: "supervisor"; readonly binaryPath: string };

export function resolveDesktopSupervisorRuntimeConfig(
  environment: NodeJS.ProcessEnv = process.env,
  fileExists: (path: string) => boolean = existsSync,
): DesktopSupervisorRuntimeConfig {
  const packaged = environment.BIGBUD_DESKTOP_PACKAGED === "1";
  const gate = environment.BIGBUD_DESKTOP_SUPERVISOR_ENABLED?.trim();
  if (gate === "0") {
    return { mode: "direct-unmanaged", reasonCode: "disabled" };
  }
  if (!packaged && gate !== "1") {
    return { mode: "direct-unmanaged", reasonCode: "standalone" };
  }
  const binaryPath = environment.BIGBUD_DESKTOP_SUPERVISOR_BINARY?.trim();
  if (!binaryPath) return { mode: "fallback-fenced", reasonCode: "binary_missing" };
  if (!fileExists(binaryPath)) {
    return { mode: "fallback-fenced", reasonCode: "binary_invalid" };
  }
  return { mode: "supervisor", binaryPath };
}

export function desktopSupervisorRestartDelayMs(attempt: number): number {
  const base = Math.min(100 * 2 ** Math.max(0, attempt - 1), 1_000);
  const jitter = (attempt * 37) % 53;
  return base + jitter;
}

export function waitForDesktopSupervisorRestart(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, desktopSupervisorRestartDelayMs(attempt)));
}
