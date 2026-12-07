import { afterEach, describe, expect, it } from "vitest";

import { credentialPromptFor } from "./sshOwnerClient.client.credentialPrompt.ts";
import { makeBindTarget } from "./sshOwnerClient.client.session.bind.ts";
import { makeSessionQueue } from "./sshOwnerClient.client.session.queue.ts";
import { makeTargetGate } from "./sshOwnerClient.client.session.targetGate.ts";
import type { TargetGateChange } from "./sshOwnerClient.client.session.targetGate.types.ts";
import type { HandshakeAttempt } from "./sshOwnerClient.client.session.targetGate.wait.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { resetHostTrustChallengesForTest } from "./sshOwnerHostTrustChallenge.ts";
import { SSH_HOST_TRUST_REQUIRED_MESSAGE } from "./sshTargetUnavailable.ts";

/**
 * An unpinned password host: the owner answers `trustRequired` (it reads the pin locally before
 * any credential) and only `inspectTrust` can name the key. Every bound verb and the connection
 * gate surface the host-trust challenge, never a password prompt that cannot succeed; a
 * `credentialRequired` (the host is pinned) goes straight to the password, with no key scan.
 */
const unknownHost = {
  state: "approvalRequired",
  challenge: Uint8Array.of(1, 2, 3),
  keyType: "ED25519",
  fingerprint: "SHA256:abc123",
} as const;

const owner = async (operation: SshOwnerClientOperation, refusal: string) => {
  if (operation.kind === "inspectTrust") return { kind: "trust", value: unknownHost };
  if (operation.kind === "inspectCredential")
    return {
      kind: "credentialState",
      value: { credential: "password", unlocked: false, attemptsRemaining: 3 },
    };
  throw new SshOwnerClientOwnerError(refusal as never);
};

afterEach(() => resetHostTrustChallengesForTest());

describe("host trust on every bound verb", () => {
  it.each([
    ["trustRequired", "host-trust", ["keyboardInteractiveBegin", "inspectTrust"]],
    ["credentialRequired", "password", ["keyboardInteractiveBegin", "inspectCredential"]],
  ])(
    "a keyboard-interactive begin refused %s raises the %s prompt",
    async (refusal, authMode, expected) => {
      const queue = makeSessionQueue();
      const sent: string[] = [];
      const bind = makeBindTarget({
        states: new Map(),
        connections: {
          run: (_id: string, _op: unknown, start: (ms: number) => Promise<unknown>) =>
            start(60_000),
          reset: () => undefined,
        } as never,
        admit: (start, options) => queue.run(start, options),
        run: (async (_state: unknown, operation: SshOwnerClientOperation) => {
          sent.push(operation.kind);
          return owner(operation, refusal);
        }) as never,
        ownerEpoch: () => new Uint8Array(),
      });
      const target = bind({ targetId: "ssh:box", generation: new Uint8Array() } as never, {});
      await expect(target.beginKeyboardInteractive(new Uint8Array(32))).rejects.toMatchObject({
        name: "SshTargetAuthRequiredError",
        authMode,
        details: { target: "ssh:box" },
        ...(authMode === "host-trust"
          ? {
              message: SSH_HOST_TRUST_REQUIRED_MESSAGE,
              details: { target: "ssh:box", hostTrust: { fingerprint: "SHA256:abc123" } },
            }
          : {}),
      });
      // One inspection for its own prompt; never both, never a second login attempt.
      expect(sent).toEqual(expected);
    },
  );

  it("the connection gate publishes the host-trust challenge with its needsCredential", async () => {
    const changes: TargetGateChange[] = [];
    const gate = makeTargetGate({
      sleep: async () => undefined,
      onChange: (change) => changes.push(change),
      handshake: async ({ onDispatch }: HandshakeAttempt) => {
        onDispatch();
        const operation = { kind: "listFolders" } as never;
        throw await credentialPromptFor(
          new SshOwnerClientOwnerError("trustRequired"),
          operation,
          "ssh:box",
          async (op) => (await owner(op, "trustRequired")) as never,
        );
      },
    });
    await gate.run("listFolders", async () => "never").catch(() => undefined);
    const needs = changes.find((change) => change.phase === "needsCredential");
    expect(needs?.reason).toBe("trustRequired");
    expect(needs?.prompt).toBe(SSH_HOST_TRUST_REQUIRED_MESSAGE);
    expect(needs?.promptDetails?.hostTrust).toMatchObject({
      challengeId: expect.stringMatching(/^rust-owner:/),
      fingerprint: "SHA256:abc123",
    });
  });
});
