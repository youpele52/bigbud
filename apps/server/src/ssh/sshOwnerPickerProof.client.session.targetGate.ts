/**
 * Per-target connection gate (readiness barrier) on the owner session.
 *
 * The owner dials, authenticates and binds a target on its first request. Without a gate,
 * every concurrent caller for a target that cannot connect (host unreachable, password or
 * passphrase needed, host key untrusted) sends its own request and waits out its own dial in
 * the session queue: a burst of Git status, terminal and provider requests turns into a
 * storm of identical failures and prompts, and holds the shared pipe for every other target.
 *
 * One state machine per target:
 * - `idle` → the next request is the single probe (`connecting`); every other request for
 *   the target awaits the probe's result instead of racing it.
 * - Probe succeeds → `ready`: waiters proceed through the FIFO queue.
 * - Probe (or any later request) fails with a connection failure → `failed`: every waiter
 *   and every new request for the target fails fast with the same error instance (one
 *   prompt, one readable reason) until the hold expires or the user repairs the target.
 * - Any other failure (a refused path, a protocol error) says nothing about the connection:
 *   the gate returns to `idle` so the next request probes again.
 *
 * Repair verbs (connect, disconnect, trust, credential and keyboard-interactive login) are
 * never held by the gate; their success resets it to `idle`. A new owner session (respawn)
 * starts with fresh gates, so its first request per target re-establishes the connection
 * before the others are released.
 *
 * @module sshOwnerPickerProof.client.session.targetGate
 */

/** Owner codes that mean the target's connection, not the request, failed. */
const CONNECTION_FAILURE_CODES = new Set([
  "transportLost",
  "targetHostUnresolved",
  "sessionQuota",
  "authRequired",
  "trustRequired",
  "hostKeyChanged",
  "trustStoreReadOnly",
  "credentialRequired",
  "credentialRejected",
  "credentialAttemptsExhausted",
  "keyboardInteractiveUnsupported",
  "routeUnavailable",
  "configUnsupported",
  "proxyCommandApprovalRequired",
  "proxyCommandChanged",
  "directiveRefused",
  "targetDisconnected",
]);

/** Connection-repair verbs: never held by a failed gate; success resets it. */
const REPAIR_KINDS = new Set([
  "connect",
  "disconnect",
  "inspectTrust",
  "approveTrust",
  "inspectCredential",
  "credentialUnlockOpen",
  "credentialUnlockCommit",
  "credentialLock",
  "keyboardInteractiveBegin",
  "keyboardInteractiveAnswer",
  "keyboardInteractiveCancel",
]);

/** How long a transport failure is shared before the next request probes again. */
export const GATE_TRANSPORT_HOLD_MS = 5_000;
/** A failure that needs the user (credential, trust, approval) is shared longer. */
export const GATE_USER_ACTION_HOLD_MS = 30_000;
const TRANSPORT_CODES = new Set(["transportLost", "targetHostUnresolved", "sessionQuota"]);

/** The owner code on an error, by field (any module instance). */
const codeOf = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null) return undefined;
  const { name, code } = error as { name?: unknown; code?: unknown };
  // The in-app credential/trust prompt error converted from an owner refusal.
  if (name === "SshTargetAuthRequiredError") return "credentialRequired";
  return name === "PickerProofOwnerError" && typeof code === "string" ? code : undefined;
};

export const isConnectionFailure = (error: unknown) => {
  const code = codeOf(error);
  return code !== undefined && CONNECTION_FAILURE_CODES.has(code);
};

type GateState =
  | { readonly kind: "idle" }
  | { readonly kind: "connecting"; readonly probe: Promise<void> }
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly error: unknown; readonly until: number };

export interface TargetGate {
  run<T>(operationKind: string, start: () => Promise<T>): Promise<T>;
  readonly state: () => GateState["kind"];
}

export function makeTargetGate(now: () => number = Date.now): TargetGate {
  let state: GateState = { kind: "idle" };
  const fail = (error: unknown) => {
    const code = codeOf(error);
    const hold =
      code && TRANSPORT_CODES.has(code) ? GATE_TRANSPORT_HOLD_MS : GATE_USER_ACTION_HOLD_MS;
    state = { kind: "failed", error, until: now() + hold };
  };
  const settle = (error: unknown) => {
    if (isConnectionFailure(error)) fail(error);
    else if (state.kind !== "failed") state = { kind: "idle" };
  };

  async function repair<T>(start: () => Promise<T>): Promise<T> {
    const result = await start();
    // The user acted on the target: the next request probes the connection afresh.
    state = { kind: "idle" };
    return result;
  }

  return {
    async run(operationKind, start) {
      if (REPAIR_KINDS.has(operationKind)) return repair(start);
      for (;;) {
        const current = state;
        if (current.kind === "failed") {
          if (now() < current.until) throw current.error;
          state = { kind: "idle" };
          continue;
        }
        if (current.kind === "connecting") {
          await current.probe;
          continue;
        }
        if (current.kind === "ready") {
          try {
            return await start();
          } catch (error) {
            if (isConnectionFailure(error)) fail(error);
            throw error;
          }
        }
        // idle: this request is the single probe for the target.
        let release!: () => void;
        state = { kind: "connecting", probe: new Promise<void>((resolve) => (release = resolve)) };
        try {
          const result = await start();
          state = { kind: "ready" };
          return result;
        } catch (error) {
          settle(error);
          throw error;
        } finally {
          release();
        }
      }
    },
    state: () => state.kind,
  };
}
