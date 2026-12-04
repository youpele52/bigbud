import { describe, expect, it } from "vitest";

import {
  keepSignInPrompt,
  sshConnectionCheck,
  sshConnectionToastKey,
  sshConnectionToastTitle,
} from "./sshConnectionState.logic";

const event = (phase: string, extra: Record<string, unknown> = {}) =>
  ({ executionTargetId: "ssh:box", phase, updatedAt: "2026-11-27T00:00:00Z", ...extra }) as never;

describe("per-host SSH connection status", () => {
  it("maps each server state onto the one remote access status", () => {
    expect(sshConnectionCheck(event("connected"))).toMatchObject({
      check: { status: "verified" },
      verified: true,
    });
    expect(sshConnectionCheck(event("reconnecting", { attempt: 2 })).check.message).toBe(
      "Reconnecting… (attempt 2 of 3)",
    );
    expect(sshConnectionCheck(event("heartbeatMissed", { missedHeartbeats: 3 }))).toMatchObject({
      check: { status: "checking" },
      verified: undefined,
    });
    expect(sshConnectionCheck(event("needsCredential")).check.status).toBe("auth_required");
    const down = sshConnectionCheck(event("disconnected", { reason: "transportLost" }));
    expect(down.check).toMatchObject({ status: "error" });
    expect(down.check.message).toContain("Reconnect to continue.");
    expect(down.check.message).not.toMatch(/transportLost|ssh:/u);
    // A host the SSH service fenced after an unconfirmed terminal start says so plainly.
    const fenced = sshConnectionCheck(event("disconnected", { reason: "outcomeUnknown" }));
    expect(fenced.check.message).toBe(
      "A terminal on this host did not start cleanly and may still be running. Reconnect to continue.",
    );
  });

  it("says an unreachable host can't be reached, with its cause", () => {
    for (const [reason, text] of [
      ["targetUnreachableTimedOut", "The connection timed out."],
      ["targetUnreachableRefused", "The host refused the connection."],
      ["targetUnreachableNoRoute", "There is no network route to the host."],
    ] as const) {
      const down = event("disconnected", { reason });
      expect(sshConnectionToastTitle(down, "dev-1")).toBe("Can't reach dev-1");
      expect(sshConnectionCheck(down).check.message).toBe(
        `${text} Check your VPN or network connection, then retry. Reconnect to continue.`,
      );
    }
    expect(
      sshConnectionToastTitle(event("disconnected", { reason: "transportLost" }), "dev-1"),
    ).toBe("dev-1 is disconnected");
    const jump = event("disconnected", { reason: "jumpHostUnreachable" });
    expect(sshConnectionToastTitle(jump, "dev-1")).toBe("Can't reach the jump host for dev-1");
    expect(sshConnectionCheck(jump).check.message).toBe(
      "A jump host on the way could not be reached. Check your VPN or network connection, then retry. Reconnect to continue.",
    );
  });

  it("toasts once per host and reason, and never for the user's own Disconnect", () => {
    expect(sshConnectionToastKey(event("connecting"))).toBeNull();
    expect(
      sshConnectionToastKey(event("disconnected", { reason: "targetDisconnected" })),
    ).toBeNull();
    expect(sshConnectionToastKey(event("disconnected", { reason: "transportLost" }))).toBe(
      "ssh:box|disconnected|transportLost",
    );
  });

  it("a sign-in state carries its prompt, so the access gate can open the right dialog", () => {
    // Review round 3 (finding 1): the state was auth_required with no prompt kind or label.
    const withPrompt = sshConnectionCheck(
      event("needsCredential", {
        prompt: "SSH password is required for dev@box. Re-enter it before using this target.",
      }),
    );
    expect(withPrompt.check).toMatchObject({
      status: "auth_required",
      authMode: "password",
      promptLabel: "dev@box",
    });
    // Without a prompt the state stays a plain sign-in notice.
    expect(sshConnectionCheck(event("needsCredential")).check.authMode).toBeNull();
  });

  it("reads a value-free prompt's kind and label from its structured details", () => {
    const hostTrust = {
      challengeId: "rust-owner:a",
      host: "box",
      keyType: "ED25519",
      fingerprint: "SHA256:x",
    };
    const trust = sshConnectionCheck(
      event("needsCredential", {
        prompt: "SSH host trust is required for this SSH host. Verify the server fingerprint.",
        promptDetails: { target: "ssh:box", hostTrust },
      }),
    ).check;
    expect(trust).toMatchObject({ authMode: "host-trust", details: { hostTrust } });
    const key = sshConnectionCheck(
      event("needsCredential", {
        prompt: "SSH key for this SSH host requires a passphrase. Enter it to unlock this target.",
        promptDetails: { keyPath: "/home/u/.ssh/id" },
      }),
    ).check;
    expect(key).toMatchObject({ authMode: "ssh-key-passphrase", promptLabel: "/home/u/.ssh/id" });
    // A shown prompt keeps its details when the state names none.
    const bare = sshConnectionCheck(event("needsCredential")).check;
    expect(keepSignInPrompt("needsCredential", trust, bare).details).toEqual(trust.details);
  });

  it("shows the state's own prompt, and keeps the shown one only when the state names none", () => {
    const fresh = sshConnectionCheck(
      event("needsCredential", {
        prompt: "SSH password is required for dev@box. Re-enter it before using this target.",
      }),
    ).check;
    const bare = sshConnectionCheck(event("needsCredential")).check;
    expect(keepSignInPrompt("needsCredential", bare, fresh)).toMatchObject({
      authMode: "password",
      promptLabel: "dev@box",
    });
    // The kind changed (host trust was approved, now a password is due): the new prompt wins.
    const trust = { ...bare, authMode: "host-trust" as const, promptLabel: "trust dev@box" };
    expect(keepSignInPrompt("needsCredential", trust, fresh)).toMatchObject({
      authMode: "password",
      promptLabel: "dev@box",
    });
    // A state without its own prompt keeps the sign-in already shown.
    expect(keepSignInPrompt("needsCredential", trust, bare)).toMatchObject({
      authMode: "host-trust",
      promptLabel: "trust dev@box",
    });
  });
});
