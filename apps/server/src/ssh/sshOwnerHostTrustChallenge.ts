import { randomBytes } from "node:crypto";

import type { SshOwnerClientTrust } from "./sshOwnerClient.codec.trust.ts";
import {
  buildSshHostTrustRequiredMessage,
  SshTargetAuthRequiredError,
} from "./sshTargetUnavailable.ts";

/**
 * Host-key challenges the owner raised for an unknown host, held for the UI as opaque ids.
 * Every path that meets an unpinned host (picker, verify, terminals, providers, Git, the target
 * gate, a sign-in) raises the same typed `host-trust` prompt from here, and
 * `trustProductionSshHost` approves exactly one of them. Each id is single-use and bound to
 * one target.
 *
 * The owner keeps one pending challenge per target and replaces it on every `inspectTrust`, so
 * a still-fresh challenge for the same target is reused instead of inspecting again: a second
 * caller never invalidates the prompt the user is already looking at.
 *
 * @module sshOwnerHostTrustChallenge
 */

interface PendingChallenge {
  readonly targetId: string;
  readonly ownerToken: Uint8Array;
  readonly error: SshTargetAuthRequiredError;
  readonly issuedAt: number;
}

/** Challenges the UI may approve; each is single-use and bound to one target. */
const challenges = new Map<string, PendingChallenge>();
export const MAX_PENDING_CHALLENGES = 64;
/** Reuse window, inside the owner's own 60 s challenge lifetime. */
export const HOST_TRUST_CHALLENGE_REUSE_MS = 45_000;

type UnverifiedTrust = SshOwnerClientTrust & { readonly state: "approvalRequired" };

/** Registers the owner's challenge and returns the typed prompt that carries it. */
export function hostTrustChallengeError(
  targetId: string,
  trust: UnverifiedTrust,
  now: number = Date.now(),
): SshTargetAuthRequiredError {
  const challengeId = `rust-owner:${randomBytes(32).toString("base64url")}`;
  evictForNewChallenge(now);
  // The challenge (host, key type, fingerprint) is a structured detail, never message text.
  const error = new SshTargetAuthRequiredError(
    targetId,
    "host-trust",
    buildSshHostTrustRequiredMessage(),
    {
      target: targetId,
      hostTrust: {
        challengeId,
        host: trust.jumpHost || (trust.jumpLeg ? `SSH jump route hop ${trust.jumpLeg}` : targetId),
        keyType: trust.keyType,
        fingerprint: trust.fingerprint,
        ...(trust.jumpLegs === undefined
          ? {}
          : { jumpLeg: trust.jumpLeg, jumpLegs: trust.jumpLegs }),
      },
    },
  );
  challenges.set(challengeId, {
    targetId,
    ownerToken: Uint8Array.from(trust.challenge),
    error,
    issuedAt: now,
  });
  return error;
}

/**
 * Makes room for one more challenge without dropping the one on screen: expired challenges go
 * first, then the oldest (the map keeps issue order).
 */
function evictForNewChallenge(now: number): void {
  if (challenges.size < MAX_PENDING_CHALLENGES) return;
  for (const [id, pending] of challenges) {
    if (now - pending.issuedAt >= HOST_TRUST_CHALLENGE_REUSE_MS) challenges.delete(id);
  }
  for (const id of challenges.keys()) {
    if (challenges.size < MAX_PENDING_CHALLENGES) break;
    challenges.delete(id);
  }
}

/** The prompt of a still-fresh, unapproved challenge for `targetId`, if any. */
export function pendingHostTrustError(
  targetId: string,
  now: number = Date.now(),
): SshTargetAuthRequiredError | undefined {
  for (const [id, pending] of challenges) {
    if (pending.targetId !== targetId) continue;
    if (now - pending.issuedAt < HOST_TRUST_CHALLENGE_REUSE_MS) return pending.error;
    challenges.delete(id);
  }
  return undefined;
}

/**
 * The host-trust prompt for `targetId` when its host is not verified: a fresh pending one, else
 * one from a new `inspectTrust`. `undefined` when the host is verified (the caller's own error
 * stands); an inspection failure rejects.
 */
export async function hostTrustPromptFor(
  targetId: string,
  inspectTrust: () => Promise<SshOwnerClientTrust>,
): Promise<SshTargetAuthRequiredError | undefined> {
  const pending = pendingHostTrustError(targetId);
  if (pending) return pending;
  const trust = await inspectTrust();
  return trust.state === "verified" ? undefined : hostTrustChallengeError(targetId, trust);
}

/** Takes (single use) the challenge `challengeId`, if it exists. */
export function takeHostTrustChallenge(
  challengeId: string,
): { readonly targetId: string; readonly ownerToken: Uint8Array } | undefined {
  const pending = challenges.get(challengeId);
  challenges.delete(challengeId);
  return pending;
}

/** Test-only reset of the pending challenge map. */
export function resetHostTrustChallengesForTest(): void {
  challenges.clear();
}
