import { randomBytes } from "node:crypto";

import type {
  ServerListRemoteFoldersInput,
  ServerListRemoteFoldersResult,
} from "@bigbud/contracts/server/server.remoteFolders";
import type {
  ServerTrustSshHostInput,
  ServerTrustSshHostResult,
} from "@bigbud/contracts/server/server.sshHostTrust";

import { invalidChallenge, ownerFailure } from "./sshOwnerOperation.errors.ts";
import type { SshOwnerClientBoundTarget } from "./sshOwnerClient.client.session.types.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { isUnsentOwnerError } from "./sshOwnerClient.client.session.queue.ts";
import { withOwnerReattach } from "./sshOwnerProductionRetry.ts";
import type { DispatchRecord } from "./sshOwnerClient.client.session.bind.ts";
import {
  readSshOwnerProductionOwner,
  type SshOwnerProductionRegistration,
} from "./sshOwnerProductionRegistry.ts";
import { descriptorServesTarget } from "./sshOwnerProductionTargets.ts";
import { publishSshRuntimePhase } from "./sshConnectionStates.ts";
import { markPromptSignal } from "./sshOwnerBackground.ts";
import { gateCodeOf } from "./sshOwnerClient.client.session.targetGate.codes.ts";
import {
  credentialRequiredError,
  type InAppCredential,
  unlockProductionCredential,
} from "./sshOwnerProductionCredential.ts";
import { RemoteTargetDisconnectedError } from "./sshTargetDisconnects.ts";
import { recordTrustedSshTarget } from "./sshTrustedTargets.ts";
import {
  isProxyApprovalFailure,
  proxyApprovalRequired,
} from "./sshOwnerProductionProxyApproval.ts";
import {
  buildSshHostTrustRequiredMessage,
  SshTargetAuthRequiredError,
} from "./sshTargetUnavailable.ts";

/**
 * Production remote-project picker over the live Rust owner (cutover rows 9,
 * 12, 17 and 51). Every call binds the exact target through the owner's own
 * descriptor resolution; the owner dials, authenticates and checks host keys.
 * Without a live owner the call is refused typed and nothing is launched.
 *
 * @module sshOwnerProductionPicker
 */

type ProductionRead = () => SshOwnerProductionRegistration | undefined;

interface PendingChallenge {
  readonly targetId: string;
  readonly ownerToken: Uint8Array;
}

/** Challenges the UI may approve; each is single-use and bound to one target. */
const challenges = new Map<string, PendingChallenge>();
const MAX_PENDING_CHALLENGES = 64;

export async function withProductionTarget<A>(
  targetId: string,
  use: (target: SshOwnerClientBoundTarget) => Promise<A>,
  signal?: AbortSignal,
  read: ProductionRead = readSshOwnerProductionOwner,
): Promise<A> {
  signal?.throwIfAborted();
  try {
    // Across an owner loss a never-sent request waits for the respawned owner and runs once.
    return await withOwnerReattach(
      read,
      (live, dispatches) => onLiveTarget(live, targetId, use, read, signal, dispatches),
      signal === undefined ? {} : { signal },
    );
  } catch (error) {
    throw error instanceof SshOwnerClientOwnerError ? ownerFailure(error) : error;
  }
}

async function onLiveTarget<A>(
  live: SshOwnerProductionRegistration,
  targetId: string,
  use: (target: SshOwnerClientBoundTarget) => Promise<A>,
  read: ProductionRead,
  signal?: AbortSignal,
  dispatches?: DispatchRecord,
): Promise<A> {
  const descriptor = await live.descriptorFor(targetId);
  if (!descriptorServesTarget(descriptor, targetId))
    throw ownerFailure(new SshOwnerClientOwnerError("targetMismatch"));
  signal?.throwIfAborted();
  const target = live.handle.target(descriptor, { signal, dispatches });
  try {
    return await use(target);
  } catch (error) {
    // Never sent: the caller retries it once on the next owner (converted there if final).
    if (error instanceof SshTargetAuthRequiredError || isUnsentOwnerError(error)) throw error;
    // A password or encrypted-key target without its unlocked master: prompt in the app.
    if (error instanceof SshOwnerClientOwnerError && error.code === "credentialRequired")
      throw (await credentialRequiredError(target, targetId)) ?? ownerFailure(error);
    if (error instanceof SshOwnerClientOwnerError && error.code === "targetDisconnected")
      throw new RemoteTargetDisconnectedError(targetId);
    // U27 step 4 / U32: a config command awaiting approval, or a refused directive.
    if (isProxyApprovalFailure(error))
      return proxyApprovalRequired(descriptor, targetId, error, read);
    throw error instanceof SshOwnerClientOwnerError ? ownerFailure(error) : error;
  }
}

/** A trust challenge the owner raised, exposed to the UI as an opaque id. */
async function hostTrustRequired(
  target: SshOwnerClientBoundTarget,
  error: SshOwnerClientOwnerError,
): Promise<never> {
  const trust = await target.inspectTrust();
  if (trust.state === "verified") throw error;
  const challengeId = `rust-owner:${randomBytes(32).toString("base64url")}`;
  if (challenges.size >= MAX_PENDING_CHALLENGES) challenges.clear();
  challenges.set(challengeId, {
    targetId: target.targetId,
    ownerToken: Uint8Array.from(trust.challenge),
  });
  // The challenge (host, key type, fingerprint) is a structured detail, never message text.
  throw new SshTargetAuthRequiredError(
    target.targetId,
    "host-trust",
    buildSshHostTrustRequiredMessage(),
    {
      target: target.targetId,
      hostTrust: {
        challengeId,
        host:
          trust.jumpHost ||
          (trust.jumpLeg ? `SSH jump route hop ${trust.jumpLeg}` : target.targetId),
        keyType: trust.keyType,
        fingerprint: trust.fingerprint,
        ...(trust.jumpLegs === undefined
          ? {}
          : { jumpLeg: trust.jumpLeg, jumpLegs: trust.jumpLegs }),
      },
    },
  );
}

async function listOnTarget(
  target: SshOwnerClientBoundTarget,
  input: ServerListRemoteFoldersInput,
): Promise<ServerListRemoteFoldersResult> {
  try {
    // The runtime id was matched to the descriptor (`descriptorServesTarget`); the bound target
    // is named by the descriptor's own id (the bare alias for an alias target).
    const listed = await target.listRemoteFolders({ ...input, executionTargetId: target.targetId });
    // An authenticated listing proves the owner verified this host's pin.
    recordTrustedSshTarget(input.executionTargetId);
    return listed;
  } catch (error) {
    if (error instanceof SshOwnerClientOwnerError && error.code === "trustRequired")
      return hostTrustRequired(target, error);
    throw error;
  }
}

export function listProductionRemoteFolders(
  input: ServerListRemoteFoldersInput,
  signal?: AbortSignal,
): Promise<ServerListRemoteFoldersResult> {
  return withProductionTarget(
    input.executionTargetId,
    (target) => listOnTarget(target, input),
    // The picker shows the sign-in prompt itself: it gets an open one at once.
    markPromptSignal(signal),
  );
}

/** The owner has no general verify verb: an authenticated listing proves access. */
export function verifyProductionTarget(input: {
  readonly executionTargetId: string;
  readonly cwd?: string;
}): Promise<{
  readonly executionTargetId: string;
  readonly message: string;
  readonly cwd: string;
}> {
  return withProductionTarget(
    input.executionTargetId,
    async (target) => {
      const { path } = await listOnTarget(target, {
        executionTargetId: input.executionTargetId,
        ...(input.cwd === undefined ? {} : { path: input.cwd }),
      });
      return {
        executionTargetId: input.executionTargetId,
        cwd: path,
        message: `Connected through the SSH owner. Remote path resolved to ${path}.`,
      };
    },
    // Verify shows the sign-in prompt itself: it gets an open one at once, never waiting
    // behind a prompt another caller took.
    markPromptSignal(),
  );
}

export async function trustProductionSshHost(
  input: ServerTrustSshHostInput,
): Promise<ServerTrustSshHostResult> {
  const pending = challenges.get(input.challengeId);
  challenges.delete(input.challengeId);
  if (!pending || pending.targetId !== input.executionTargetId) throw invalidChallenge();
  if (input.cancel) return { message: "SSH host trust request canceled." };
  return withProductionTarget(pending.targetId, async (target) => {
    try {
      const trust = await target.approveTrust(pending.ownerToken);
      if (trust.state !== "verified") throw new SshOwnerClientOwnerError("protocolError");
      recordTrustedSshTarget(pending.targetId);
      return { message: "SSH host trusted." };
    } catch (error) {
      if (error instanceof SshOwnerClientOwnerError && error.code === "operationDenied")
        throw invalidChallenge();
      throw error;
    }
  });
}

/** Owner Connect/Disconnect rotate the target generation and close its master. */
export function transitionProductionTarget(
  executionTargetId: string,
  action: "connect" | "disconnect",
): Promise<{ readonly executionTargetId: string; readonly disconnected: boolean }> {
  return withProductionTarget(executionTargetId, async (target) => {
    const result = action === "connect" ? await target.connect() : await target.disconnect();
    if (result.state !== (action === "connect" ? "connected" : "disconnected"))
      throw ownerFailure(new SshOwnerClientOwnerError("protocolError"));
    return { executionTargetId, disconnected: result.state === "disconnected" };
  });
}

/** Test-only reset of the pending challenge map. */
export function resetProductionPickerChallengesForTest(): void {
  challenges.clear();
}

/**
 * In-app password or key passphrase for one target (v1.credential.proto). The owner reads the
 * secret from its private per-lease socket; the buffer is zeroed after the write.
 */
export function unlockProductionSshCredential(input: {
  readonly executionTargetId: string;
  readonly credential: InAppCredential;
  readonly secret: Buffer;
}): Promise<{ readonly message: string }> {
  return withProductionTarget(input.executionTargetId, async (target) => {
    await unlockProductionCredential(target, input.credential, input.secret);
    return {
      message: input.credential === "password" ? "SSH password accepted." : "SSH key unlocked.",
    };
  }).finally(() => input.secret.fill(0));
}

/** Manual Reconnect: the target's connection gate leaves `disconnected` and probes afresh. */
/**
 * Manual Reconnect. When it cannot even start (no owner, the target refused), the shown status
 * settles on `disconnected` with why, instead of staying as it was with nothing visible.
 */
export async function resetProductionTargetConnection(
  executionTargetId: string,
  read: ProductionRead = readSshOwnerProductionOwner,
): Promise<void> {
  try {
    await withProductionTarget(
      executionTargetId,
      async (target) => target.resetConnection?.(),
      undefined,
      read,
    );
  } catch (error) {
    publishSshRuntimePhase(executionTargetId, {
      phase: "disconnected",
      reason: reconnectFailureReason(error),
    });
    throw error;
  }
}

/** A value-free reason: the owner code, or the typed refusal's own code. */
function reconnectFailureReason(error: unknown): string {
  const code = gateCodeOf(error) ?? (error as { code?: unknown } | null)?.code;
  if (code === "sshOwnerUnavailable" || code === undefined) return "ownerUnavailable";
  return typeof code === "string" && /^[A-Za-z:]{1,64}$/u.test(code) ? code : "reprobeFailed";
}
