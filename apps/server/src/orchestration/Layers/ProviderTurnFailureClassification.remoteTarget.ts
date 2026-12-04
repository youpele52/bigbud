/**
 * Remote-target turn-start failures: the SSH target was unavailable (credential needed, user
 * Disconnect, unreachable host), so the provider session itself is not at fault. They are never
 * classified `session-dead`, which keeps them out of in-place recovery and automatic forks.
 *
 * @module ProviderTurnFailureClassification.remoteTarget
 */
import type {
  TurnStartFailureClass,
  TurnStartRemoteTargetFailure,
} from "@bigbud/contracts/orchestration/orchestration.turnFailure.ts";
import { Cause } from "effect";

import { sshErrorInfoOf } from "../../ssh/sshErrorDetails.ts";
import { describeRemoteTargetUnavailable } from "../../ssh/sshTargetUnavailable.ts";

/** The `remoteTarget` marker for a turn-start failure (a `Cause` or an error value), if any. */
export function describeRemoteTargetTurnStartFailure(
  failure: unknown,
): TurnStartRemoteTargetFailure | undefined {
  const error = Cause.isCause(failure) ? Cause.squash(failure) : failure;
  const marker = describeRemoteTargetUnavailable(error);
  if (marker === undefined) return undefined;
  // The stored marker keeps the specifics for the web (target, key path, raw SSH output), never
  // a host-key or command challenge: those are single-use and expire.
  const {
    hostTrust: _trust,
    proxyApproval: _proxy,
    target,
    ...rest
  } = sshErrorInfoOf(error)?.details ?? {};
  // The target is already the marker's own `executionTargetId` when they agree.
  const details =
    target === undefined || target === marker.executionTargetId ? rest : { ...rest, target };
  return Object.keys(details).length === 0 ? marker : { ...marker, details };
}

/** `auth-or-quota` when the user must supply a credential; `unknown` for disconnected/unreachable. */
export function remoteTargetFailureClass(
  remoteTarget: TurnStartRemoteTargetFailure,
): TurnStartFailureClass {
  return remoteTarget.reason === "auth-required" ? "auth-or-quota" : "unknown";
}
