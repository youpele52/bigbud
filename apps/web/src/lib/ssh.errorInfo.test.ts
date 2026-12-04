import { describe, expect, it } from "vitest";

import { resolveRemoteExecutionFailureStatus } from "../hooks/useRemoteExecutionAccessGate.shared";
import { getSshAuthPrompt, getSshHostTrustChallenge, getSshPromptKeyPath } from "./ssh";
import {
  readSshErrorDetails,
  readSshErrorInfo,
  sshAuthModeFromText,
  sshPromptInfo,
} from "./ssh.errorInfo";
import { getSshProxyApprovalChallenge } from "./ssh.proxyApproval";
import { inferRemoteTargetFailure } from "./remoteTargetFailure";

// The value-free texts current servers send (the host is "this SSH host").
const KEY_TEXT = "SSH key for this SSH host requires a passphrase. Enter it to unlock this target.";
const PASSWORD_TEXT =
  "SSH password is required for this SSH host. Re-enter it before using this target.";
const TRUST_TEXT =
  "SSH host trust is required for this SSH host. Verify the server fingerprint to continue.";
const PROXY_TEXT =
  "SSH command approval is required for this SSH host. Review the command in its SSH config to continue.";

const hostTrust = {
  challengeId: "rust-owner:abc",
  host: "devbox:2222",
  keyType: "ED25519",
  fingerprint: "SHA256:abc123",
};
const proxyApproval = {
  challengeId: "rust-owner-proxy:abc",
  kind: "proxy-command",
  commandText: "connect %h",
  executablePath: "/opt/tools/connect",
  executableSha256: "a".repeat(64),
  changed: false,
} as const;

describe("structured-first SSH prompt parsing", () => {
  it("reads the typed payload of an RPC error and ignores invalid ones", () => {
    const error = Object.assign(new Error(KEY_TEXT), {
      ssh: { reason: "auth-required", authMode: "ssh-key-passphrase", details: { keyPath: "/k" } },
    });
    expect(readSshErrorInfo(error)).toEqual(error.ssh);
    expect(readSshErrorInfo(Object.assign(new Error("x"), { ssh: { reason: "nope" } }))).toBeNull();
    expect(readSshErrorInfo(new Error(KEY_TEXT))).toBeNull();
    expect(readSshErrorInfo("text")).toBeNull();
  });

  it("reads only the specifics of a valid payload", () => {
    const details = { raw: "kex_exchange_identification: read: reset" };
    const error = Object.assign(new Error("x"), { ssh: { reason: "failed", details } });
    expect(readSshErrorDetails(error)).toEqual(details);
    expect(readSshErrorDetails(Object.assign(new Error("x"), { ssh: { reason: "failed" } }))).toBe(
      null,
    );
    expect(readSshErrorDetails(Object.assign(new Error("x"), { ssh: { reason: "no" } }))).toBe(
      null,
    );
    expect(readSshErrorDetails(new Error("x"))).toBeNull();
  });

  it("takes the kind, label and details from the structured payload", () => {
    const details = { target: "ssh:host=devbox&user=alice", keyPath: "/Users/alice/.ssh/id" };
    expect(
      getSshAuthPrompt(KEY_TEXT, {
        reason: "auth-required",
        authMode: "ssh-key-passphrase",
        details,
      }),
    ).toEqual({ mode: "ssh-key-passphrase", label: details.keyPath, details });
    expect(
      getSshAuthPrompt(PASSWORD_TEXT, {
        reason: "auth-required",
        authMode: "password",
        details: { target: "ssh:host=devbox" },
      }),
    ).toEqual({
      mode: "password",
      label: "ssh:host=devbox",
      details: { target: "ssh:host=devbox" },
    });
    const trust = getSshAuthPrompt(TRUST_TEXT, {
      reason: "auth-required",
      authMode: "host-trust",
      details: { hostTrust },
    });
    expect(trust?.mode).toBe("host-trust");
    expect(getSshHostTrustChallenge(trust!.label, trust!.details)).toEqual(hostTrust);
    const proxy = getSshAuthPrompt(PROXY_TEXT, {
      reason: "auth-required",
      authMode: "proxy-command",
      details: { proxyApproval },
    });
    expect(getSshProxyApprovalChallenge(proxy!.label, proxy!.details)).toEqual(proxyApproval);
  });

  it("falls back to the text of older servers", () => {
    expect(
      getSshAuthPrompt("SSH key '~/.ssh/id' requires a passphrase. Load it into ssh-agent."),
    ).toEqual({ mode: "ssh-key-passphrase", label: "~/.ssh/id", details: null });
    const legacyTrust = `SSH host trust is required: ${JSON.stringify(hostTrust)}`;
    expect(getSshHostTrustChallenge(getSshAuthPrompt(legacyTrust)!.label)).toEqual(hostTrust);
    const legacyProxy = `SSH command approval is required: ${JSON.stringify(proxyApproval)}`;
    expect(getSshAuthPrompt(legacyProxy)?.mode).toBe("proxy-command");
  });

  it("recognizes value-free texts without their payload, but never opens a decision blind", () => {
    expect(sshAuthModeFromText(KEY_TEXT)).toBe("ssh-key-passphrase");
    expect(sshAuthModeFromText(PASSWORD_TEXT)).toBe("password");
    expect(sshAuthModeFromText(TRUST_TEXT)).toBe("host-trust");
    expect(sshAuthModeFromText(PROXY_TEXT)).toBe("proxy-command");
    expect(sshAuthModeFromText("The folder is unavailable.")).toBeNull();
    // A passphrase prompt still opens; its unknown key shows generic copy.
    const key = getSshAuthPrompt(KEY_TEXT)!;
    expect(key.mode).toBe("ssh-key-passphrase");
    expect(getSshPromptKeyPath(key.label, key.details)).toBeNull();
    expect(getSshPromptKeyPath("~/.ssh/id", null)).toBe("~/.ssh/id");
    // Host trust and command approval need their challenge to be shown.
    expect(getSshAuthPrompt(TRUST_TEXT)).toBeNull();
    expect(getSshAuthPrompt(PROXY_TEXT)).toBeNull();
    // A persisted turn failure keeps its kind from the value-free text.
    expect(inferRemoteTargetFailure(`Failed to start: ${TRUST_TEXT}`)).toEqual({
      reason: "auth-required",
      authMode: "host-trust",
    });
  });

  it("derives a connection state's prompt kind from its details", () => {
    expect(sshPromptInfo(TRUST_TEXT, { hostTrust })).toEqual({
      reason: "auth-required",
      authMode: "host-trust",
      details: { hostTrust },
    });
    expect(sshPromptInfo("Something else.", undefined)).toBeNull();
  });

  it("keeps a failure's details and moves older servers' raw SSH output to them", () => {
    const status = resolveRemoteExecutionFailureStatus(
      "The SSH connection failed. Check that the configured host and port are reachable.",
      { reason: "unreachable", details: { target: "ssh:devbox", raw: "ssh: connect to host" } },
    );
    expect(status.details).toEqual({ target: "ssh:devbox", raw: "ssh: connect to host" });
    const legacy = resolveRemoteExecutionFailureStatus(
      "Could not reserve the folder: Permission denied (publickey).",
    );
    expect(legacy.message).toBe("Could not reserve the folder.");
    expect(legacy.details).toEqual({ raw: "Permission denied (publickey)." });
  });
});
