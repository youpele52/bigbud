import { afterEach, describe, expect, it, vi } from "vitest";

import { credentialPromptFor } from "./sshOwnerClient.client.credentialPrompt.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { sshOwnerErrorMessage } from "./sshOwnerErrorMessages.ts";
import {
  HOST_TRUST_CHALLENGE_REUSE_MS,
  hostTrustChallengeError,
  MAX_PENDING_CHALLENGES,
  pendingHostTrustError,
  takeHostTrustChallenge,
} from "./sshOwnerHostTrustChallenge.ts";
import {
  listProductionRemoteFolders,
  resetProductionPickerChallengesForTest,
  trustProductionSshHost,
  verifyProductionTarget,
} from "./sshOwnerProductionPicker.ts";
import {
  registerSshOwnerProductionOwner,
  resetSshOwnerProductionOwnerForTest,
} from "./sshOwnerProductionRegistry.ts";
import type { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

const runtimeId = "ssh:host=box&auth=password";
const token = Uint8Array.of(9, 8, 7);
const unknownHost = {
  state: "approvalRequired",
  challenge: token,
  keyType: "ED25519",
  fingerprint: "SHA256:abc123",
} as const;
const verified = { state: "verified", keyType: "ED25519", fingerprint: "SHA256:abc123" } as const;
const password = { credential: "password", unlocked: false, attemptsRemaining: 3 } as const;

/** A live owner whose one bound target answers as given (an unconverted refusal). */
function liveOwner(target: Record<string, unknown>) {
  const bound = { targetId: runtimeId, ...target };
  registerSshOwnerProductionOwner({
    handle: { state: () => "open", target: () => bound } as never,
    descriptorFor: async () => ({ kind: "structured", targetId: runtimeId }) as never,
  });
  return bound;
}

afterEach(() => {
  resetProductionPickerChallengesForTest();
  resetSshOwnerProductionOwnerForTest();
});

describe("host trust before the password", () => {
  it("approves a challenge the session path raised for an unknown password host", async () => {
    const inspect = vi.fn(async (operation: SshOwnerClientOperation) =>
      operation.kind === "inspectTrust"
        ? ({ kind: "trust", value: unknownHost } as never)
        : ({ kind: "credentialState", value: password } as never),
    );
    const prompt = (await credentialPromptFor(
      new SshOwnerClientOwnerError("trustRequired"),
      { kind: "keyboardInteractiveBegin" } as never,
      runtimeId,
      inspect,
    )) as SshTargetAuthRequiredError;
    expect(prompt.authMode).toBe("host-trust");
    const approveTrust = vi.fn(async () => verified);
    liveOwner({ approveTrust });
    const challengeId = prompt.details!.hostTrust!.challengeId;
    await expect(
      trustProductionSshHost({ executionTargetId: runtimeId, challengeId } as never),
    ).resolves.toEqual({ message: "SSH host trusted." });
    expect(approveTrust).toHaveBeenCalledWith(token);
    // Single use: the approved challenge is gone, and no stale prompt is reused.
    expect(pendingHostTrustError(runtimeId)).toBeUndefined();
    await expect(
      trustProductionSshHost({ executionTargetId: runtimeId, challengeId } as never),
    ).rejects.toThrow();
  });

  it("verify on an unconverted refusal asks for trust first, then the password", async () => {
    // The owner reads the pin before the credential: trustRequired until the host is pinned.
    let refusal = "trustRequired";
    const inspectTrust = vi.fn(async () => unknownHost);
    liveOwner({
      listRemoteFolders: async () => Promise.reject(new SshOwnerClientOwnerError(refusal as never)),
      inspectTrust,
      inspectCredential: async () => password,
    });
    await expect(verifyProductionTarget({ executionTargetId: runtimeId })).rejects.toMatchObject({
      authMode: "host-trust",
      details: { target: runtimeId, hostTrust: { fingerprint: "SHA256:abc123" } },
    });
    // Approved elsewhere: the pending prompt is taken, the host is now pinned.
    resetProductionPickerChallengesForTest();
    refusal = "credentialRequired";
    await expect(verifyProductionTarget({ executionTargetId: runtimeId })).rejects.toMatchObject({
      authMode: "password",
      details: { target: runtimeId },
    });
    // No key scan for the password prompt.
    expect(inspectTrust).toHaveBeenCalledOnce();
  });

  it("re-inspects once a pending challenge is older than the reuse window", async () => {
    const inspectTrust = vi.fn(async () => unknownHost);
    liveOwner({
      listRemoteFolders: async () => Promise.reject(new SshOwnerClientOwnerError("trustRequired")),
      inspectTrust,
    });
    const first = await verifyProductionTarget({ executionTargetId: runtimeId }).catch((e) => e);
    const again = await verifyProductionTarget({ executionTargetId: runtimeId }).catch((e) => e);
    expect(again).toBe(first);
    expect(inspectTrust).toHaveBeenCalledOnce();
    const later = Date.now() + HOST_TRUST_CHALLENGE_REUSE_MS + 1;
    expect(pendingHostTrustError(runtimeId, later)).toBeUndefined();
  });

  it("binds an alias target's picker challenge to the runtime id the UI sends back", async () => {
    const aliasRuntimeId = "ssh:box";
    let trust: object = unknownHost;
    const approveTrust = vi.fn(async () => {
      trust = verified;
      return verified;
    });
    const listRemoteFolders = vi.fn(async (input: { executionTargetId: string }) =>
      trust === verified
        ? { executionTargetId: input.executionTargetId, path: "/home/me", entries: [] }
        : Promise.reject(new SshOwnerClientOwnerError("trustRequired")),
    );
    // The bound target is named by the descriptor's own id: the bare alias.
    const bound = {
      targetId: "box",
      listRemoteFolders,
      inspectTrust: async () => trust,
      approveTrust,
    };
    const descriptorFor = vi.fn(async () => ({ kind: "alias", targetId: "box" }) as never);
    registerSshOwnerProductionOwner({
      handle: { state: () => "open", target: () => bound } as never,
      descriptorFor,
    });
    const prompt = (await listProductionRemoteFolders({
      executionTargetId: aliasRuntimeId,
    }).catch((e) => e)) as SshTargetAuthRequiredError;
    expect(prompt).toMatchObject({ authMode: "host-trust", details: { target: aliasRuntimeId } });
    const challengeId = prompt.details!.hostTrust!.challengeId;
    await expect(
      trustProductionSshHost({ executionTargetId: aliasRuntimeId, challengeId } as never),
    ).resolves.toEqual({ message: "SSH host trusted." });
    expect(approveTrust).toHaveBeenCalledWith(token);
    expect(descriptorFor).toHaveBeenLastCalledWith(aliasRuntimeId);
    await expect(
      listProductionRemoteFolders({ executionTargetId: aliasRuntimeId }),
    ).resolves.toMatchObject({ path: "/home/me" });
  });

  it("evicts expired challenges first, then the oldest, never the newest", () => {
    const start = 1_000_000;
    const ids = Array.from({ length: MAX_PENDING_CHALLENGES }, (_, index) => {
      // The first two are expired by the time the map is full.
      const issuedAt = index < 2 ? start - HOST_TRUST_CHALLENGE_REUSE_MS : start + index;
      return hostTrustChallengeError(`ssh:t${index}`, unknownHost, issuedAt).details!.hostTrust!
        .challengeId;
    });
    const now = start + MAX_PENDING_CHALLENGES;
    const added = hostTrustChallengeError("ssh:new", unknownHost, now).details!.hostTrust!
      .challengeId;
    // Expired ones made room; every fresh one (the one on screen included) survives.
    expect(takeHostTrustChallenge(ids[0]!)).toBeUndefined();
    expect(takeHostTrustChallenge(ids[1]!)).toBeUndefined();
    expect(takeHostTrustChallenge(ids[2]!)).toBeDefined();
    expect(takeHostTrustChallenge(ids.at(-1)!)).toBeDefined();
    expect(takeHostTrustChallenge(added)).toBeDefined();
    // Full of fresh challenges: only the oldest goes.
    resetProductionPickerChallengesForTest();
    const fresh = Array.from(
      { length: MAX_PENDING_CHALLENGES },
      (_, index) =>
        hostTrustChallengeError(`ssh:t${index}`, unknownHost, start + index).details!.hostTrust!
          .challengeId,
    );
    hostTrustChallengeError("ssh:new", unknownHost, now);
    expect(takeHostTrustChallenge(fresh[0]!)).toBeUndefined();
    expect(takeHostTrustChallenge(fresh[1]!)).toBeDefined();
    expect(takeHostTrustChallenge(fresh.at(-1)!)).toBeDefined();
  });

  it("asks the user to confirm the host key instead of retrying", () => {
    expect(sshOwnerErrorMessage("trustRequired")).toBe("Confirm this SSH host's key to continue.");
  });
});
