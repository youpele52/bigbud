import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails.ts";

import type { Barrier, HandshakeAttempt } from "./sshOwnerClient.client.session.targetGate.wait.ts";

/**
 * Types, limits and defaults of the per-target connection gate
 * (`sshOwnerClient.client.session.targetGate`).
 *
 * @module sshOwnerClient.client.session.targetGate.types
 */

export type TargetGatePhase =
  | "idle"
  | "connecting"
  | "connected"
  | "needsCredential"
  | "reconnecting"
  | "disconnected";

export interface TargetGateChange {
  readonly phase: TargetGatePhase;
  readonly reason?: string;
  readonly attempt?: number;
  /** `needsCredential`: the sign-in prompt's own message, so the UI can open the right dialog. */
  readonly prompt?: string;
  /** `needsCredential`: the prompt's structured details (key path, host-key or command challenge). */
  readonly promptDetails?: SshErrorDetails;
}

export const GATE_HANDSHAKE_TIMEOUT_MS = 30_000;
/** One deadline per request for all of its waits (handshake, reconnect, sign-in, queue). */
export const GATE_REQUEST_DEADLINE_MS = 60_000;
export const GATE_CREDENTIAL_WAIT_MS = 60_000;
/** A delivered sign-in prompt not acted on this long is delivered again to the next caller. */
export const GATE_PROMPT_REARM_MS = 20_000;
/** After a handshake that never reached the owner (busy queue) or failed untyped. */
export const GATE_ATTEMPT_COOLDOWN_MS = 1_000;
export const GATE_MAX_WAITERS = 256;
/** Fixture sessions (no handshake) share a failure this long before the next probe. */
export const GATE_TRANSPORT_HOLD_MS = 5_000;
export const GATE_USER_ACTION_HOLD_MS = 30_000;
export const GATE_RECONNECT_DELAYS_MS: readonly number[] = [500, 2_000, 5_000];
/** A sent request that is unsafe to repeat waits at most this long to learn how a reconnect ended. */
export const GATE_UNSAFE_LOSS_WAIT_MS = 10_000;

export interface TargetGateOptions {
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The dedicated dialling read; absent (fixtures): no handshake and no reconnects. */
  readonly handshake?: (attempt: HandshakeAttempt) => Promise<unknown>;
  readonly handshakeTimeoutMs?: number;
  readonly reconnectDelaysMs?: readonly number[];
  readonly requestDeadlineMs?: number;
  readonly credentialWaitMs?: number;
  /** How long a lost unsafe request waits to learn the reconnect's outcome (default 10 s). */
  readonly unsafeLossWaitMs?: number;
  readonly maxWaiters?: number;
  /** The session is closed: stop publishing and end reconnect loops. */
  readonly closed?: () => boolean;
  readonly onChange?: (change: TargetGateChange) => void;
  /** The plain, host-named error a fenced target answers with (default: the owner's own). */
  readonly describeFence?: (error: unknown) => unknown;
}

export interface TargetGateRunOptions {
  readonly replaySafe?: boolean;
  readonly signal?: AbortSignal | undefined;
  /**
   * `false` for background work nobody is looking at (heartbeat, re-probe, terminal output
   * polls, monitors): it never takes the one sign-in prompt, which stays for a user action.
   */
  readonly carriesPrompt?: boolean;
  /**
   * `true` for the user's own sign-in surface (Verify, the remote folder picker): it shows the
   * prompt itself, so it gets an open prompt at once instead of waiting until another caller's
   * delivery goes stale. Ignored for background work.
   */
  readonly promptsUser?: boolean;
}

export type State =
  /** `failure`: a handshake that never reached the owner, shared until `until`. */
  | {
      readonly phase: "idle";
      readonly failure?: { readonly error: unknown; readonly until: number };
    }
  | { readonly phase: "connected" }
  | {
      readonly phase: "connecting" | "reconnecting";
      readonly barrier: Barrier;
      readonly epoch: number;
    }
  | {
      readonly phase: "needsCredential";
      readonly error: unknown;
      readonly barrier: Barrier;
      deliveredAt: number | undefined;
      /** Deliveries so far: a waiter re-opens the prompt only if none happened while it waited. */
      deliveries: number;
      /** Fixture sessions: fail fast until then. */
      readonly until?: number;
    }
  | {
      readonly phase: "disconnected";
      readonly error: unknown;
      readonly until?: number;
      /** The owner fenced the target (a terminal start with an unknown outcome). */
      readonly fenced?: true;
    };

export interface TargetGate {
  /** `start` gets the time left of the request's single deadline (for its queue wait). */
  run<T>(
    kind: string,
    start: (remainingMs: number) => Promise<T>,
    options?: TargetGateRunOptions,
  ): Promise<T>;
  readonly state: () => TargetGatePhase;
  /** Manual Reconnect (or a new owner adopting the target): run the handshake afresh. */
  readonly reset: () => Promise<void>;
  /** A missed-heartbeat limit: reconnect (no-op unless connected). */
  readonly connectionLost: (reason: string) => void;
  /** The owner fenced this target (shown disconnected until a manual Reconnect). */
  readonly fenced: () => boolean;
}

/**
 * The owner's answer for a target it fenced: a terminal start whose child it could not
 * confirm (`outcome_unknown`). Every later request for that target gets it until a
 * Connect/Disconnect confirms the reap, so the host is shown disconnected, not connected.
 */
export const FENCE_CODE = "outcomeUnknown";
/** A fence shows on a read (never ambiguous on its own) or on the terminal start itself. */
export const FENCE_START_KIND = "openSshOwnerTerminal";

export const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());
export const barrierOf = (state: State) => ("barrier" in state ? state.barrier : undefined);
