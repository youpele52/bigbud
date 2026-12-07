import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  ServerUnlockSshKeyError,
  ServerUnlockSshPasswordError,
  ServerVerifyExecutionTargetError,
} from "./server";
import { ServerSshKeyboardInteractiveError } from "./server.sshKeyboardInteractive";
import { ServerListRemoteFoldersError } from "./server.remoteFolders";
import { SshConnectionStateEvent } from "./server.sshConnectionState";
import {
  SSH_ERROR_DETAILS_RAW_MAX_LENGTH,
  SshErrorDetails,
  SshErrorInfo,
} from "./server.sshErrorDetails";

const hostTrust = {
  challengeId: "rust-owner:abc",
  host: "box.example:2222",
  keyType: "ED25519",
  fingerprint: "SHA256:abc123",
};

describe("SSH error details contracts", () => {
  it("decodes every optional specific and the typed reason", () => {
    const value = {
      reason: "auth-required",
      authMode: "ssh-key-passphrase",
      details: {
        target: "ssh:host=box.example&user=alice",
        destination: "alice@box.example:2222",
        keyPath: "/Users/alice/.ssh/id_ed25519",
        raw: "ssh: connect to host box.example port 2222: Connection refused",
        hostTrust,
      },
    };
    expect(Schema.decodeUnknownSync(SshErrorInfo)(value)).toEqual(value);
    expect(Schema.decodeUnknownSync(SshErrorInfo)({ reason: "unreachable" })).toEqual({
      reason: "unreachable",
    });
  });

  it("refuses unknown reasons and unbounded raw output", () => {
    expect(() => Schema.decodeUnknownSync(SshErrorInfo)({ reason: "other" })).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(SshErrorDetails)({
        raw: "x".repeat(SSH_ERROR_DETAILS_RAW_MAX_LENGTH + 1),
      }),
    ).toThrow();
  });

  it("travels on the SSH RPC errors and the connection state, optionally", () => {
    const ssh = { reason: "auth-required", authMode: "host-trust", details: { hostTrust } };
    const verify = Schema.decodeUnknownSync(ServerVerifyExecutionTargetError)({
      _tag: "ServerVerifyExecutionTargetError",
      message: "SSH host trust is required for this SSH host.",
      ssh,
    });
    expect(verify.ssh).toEqual(ssh);
    const folders = Schema.decodeUnknownSync(ServerListRemoteFoldersError)({
      _tag: "ServerListRemoteFoldersError",
      message: "Can't reach this SSH host.",
    });
    expect(folders.ssh).toBeUndefined();
    const event = Schema.decodeUnknownSync(SshConnectionStateEvent)({
      executionTargetId: "ssh:box",
      phase: "needsCredential",
      prompt: "SSH host trust is required for this SSH host.",
      promptDetails: { hostTrust },
      updatedAt: "2026-11-28T00:00:00.000Z",
    });
    expect(event.promptDetails?.hostTrust?.fingerprint).toBe("SHA256:abc123");
  });

  it("travels on the sign-in errors, so a login can switch to the host-key decision", () => {
    const ssh = { reason: "auth-required", authMode: "host-trust", details: { hostTrust } };
    const message = "SSH host trust is required for this SSH host.";
    const password = Schema.decodeUnknownSync(ServerUnlockSshPasswordError)({
      _tag: "ServerUnlockSshPasswordError",
      message,
      ssh,
    });
    expect(password.ssh).toEqual(ssh);
    const key = Schema.decodeUnknownSync(ServerUnlockSshKeyError)({
      _tag: "ServerUnlockSshKeyError",
      message,
    });
    expect(key.ssh).toBeUndefined();
    const login = Schema.decodeUnknownSync(ServerSshKeyboardInteractiveError)({
      _tag: "ServerSshKeyboardInteractiveError",
      message,
      reason: "unavailable",
      ssh,
    });
    expect(login.ssh?.details?.hostTrust?.challengeId).toBe("rust-owner:abc");
  });
});
