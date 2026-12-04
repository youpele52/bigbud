import * as Schema from "effect/Schema";

import { SshErrorDetails } from "./server.sshErrorDetails";

/**
 * Per-host SSH connection state, published by the server for one status per host.
 *
 * `needsCredential` waits for a sign-in, unlock, host-trust or approval; `heartbeatMissed`
 * is a connected host whose keep-alive pings are failing (below the limit); `disconnected`
 * stays until the user reconnects. `reason` is a value-free owner code.
 */
export const SSH_CONNECTION_STATE_WS_METHODS = {
  subscribe: "server.subscribeSshConnectionStates",
} as const;

export const SshConnectionPhase = Schema.Literals([
  "connecting",
  "connected",
  "needsCredential",
  "heartbeatMissed",
  "reconnecting",
  "disconnected",
]);
export type SshConnectionPhase = typeof SshConnectionPhase.Type;

export const SshConnectionStateEvent = Schema.Struct({
  executionTargetId: Schema.String.check(Schema.isMaxLength(2048)),
  phase: SshConnectionPhase,
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  /** Reconnect attempt, 1-based, while `reconnecting`. */
  attempt: Schema.optional(Schema.Number),
  /** Consecutive missed heartbeats while `heartbeatMissed`. */
  missedHeartbeats: Schema.optional(Schema.Number),
  /**
   * `needsCredential`: the sign-in prompt's own value-free message (password, key passphrase,
   * host trust or command approval), so any surface can open the right dialog without another
   * request.
   */
  prompt: Schema.optional(Schema.String.check(Schema.isMaxLength(2048))),
  /** `needsCredential`: the prompt's specifics (key path, host-key or command challenge). */
  promptDetails: Schema.optional(SshErrorDetails),
  updatedAt: Schema.String,
});
export type SshConnectionStateEvent = typeof SshConnectionStateEvent.Type;
