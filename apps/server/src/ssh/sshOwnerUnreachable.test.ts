import { describe, expect, it, vi } from "vitest";

import { sshErrorInfoOf, sshRpcFailure } from "./sshErrorDetails.ts";
import {
  SSH_UNREACHABLE_HOST_MESSAGE,
  SSH_UNREACHABLE_JUMP_HOST_MESSAGE,
  sshOwnerErrorMessage,
  sshOwnerUnreachableCause,
} from "./sshOwnerErrorMessages.ts";
import {
  isConnectionFailure,
  UNREACHABLE_CODES,
} from "./sshOwnerClient.client.session.targetGate.codes.ts";
import {
  makeTargetGate,
  type TargetGateChange,
} from "./sshOwnerClient.client.session.targetGate.ts";
import type { HandshakeAttempt } from "./sshOwnerClient.client.session.targetGate.wait.ts";
import { decodeOwnerError, SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { describeRemoteTargetUnavailable } from "./sshTargetUnavailable.ts";

const CODES = [
  [99, "targetUnreachableTimedOut", "Connection timed out (the host did not answer)"],
  [
    100,
    "targetUnreachableRefused",
    "Connection refused (nothing accepted the connection on the SSH port)",
  ],
  [101, "targetUnreachableNoRoute", "No route to host (the network has no path to it)"],
] as const;

const failing =
  (code: (typeof CODES)[number][1]) =>
  ({ onDispatch }: HandshakeAttempt) => {
    onDispatch();
    return Promise.reject(new SshOwnerClientOwnerError(code));
  };

describe("unreachable SSH host", () => {
  it("decodes each wire code to its own cause and one neutral headline", () => {
    for (const [wire, code, cause] of CODES) {
      expect(decodeOwnerError(wire)).toBe(code);
      expect(sshOwnerErrorMessage(code)).toBe(SSH_UNREACHABLE_HOST_MESSAGE);
      expect(sshOwnerUnreachableCause(code)).toBe(cause);
      expect(UNREACHABLE_CODES.has(code)).toBe(true);
      expect(isConnectionFailure(new SshOwnerClientOwnerError(code))).toBe(true);
    }
    expect(SSH_UNREACHABLE_HOST_MESSAGE).toBe(
      "Can't reach this SSH host. Check your VPN or network connection, then retry.",
    );
    expect(sshOwnerUnreachableCause("targetHostUnresolved")).toBe("Host name not found");
    // A jump host on the way is named as such, never as the target.
    expect(decodeOwnerError(102)).toBe("jumpHostUnreachable");
    expect(sshOwnerErrorMessage("jumpHostUnreachable")).toBe(SSH_UNREACHABLE_JUMP_HOST_MESSAGE);
    expect(SSH_UNREACHABLE_JUMP_HOST_MESSAGE).toBe(
      "Can't reach the jump host for this SSH host. Check your VPN or network connection, then retry.",
    );
    expect(sshOwnerUnreachableCause("jumpHostUnreachable")).toMatch(/^A jump host on the way/u);
    expect(UNREACHABLE_CODES.has("jumpHostUnreachable")).toBe(true);
    expect(
      describeRemoteTargetUnavailable(new SshOwnerClientOwnerError("jumpHostUnreachable"))?.reason,
    ).toBe("unreachable");
    expect(sshOwnerUnreachableCause("transportLost")).toBeUndefined();
  });

  it("is an unreachable target with its cause only in the client's details", () => {
    const error = new SshOwnerClientOwnerError("targetUnreachableTimedOut");
    expect(error.name).toBe("SshOwnerClientOwnerError");
    const legacyError = { name: "PickerProofOwnerError", code: "targetUnreachableTimedOut" };
    expect(isConnectionFailure(legacyError)).toBe(true);
    expect(describeRemoteTargetUnavailable(legacyError)?.reason).toBe("unreachable");
    expect(describeRemoteTargetUnavailable(error)?.reason).toBe("unreachable");
    expect(sshErrorInfoOf(error, "ssh:host=10.0.0.5&user=dev&port=22")).toEqual({
      reason: "unreachable",
      details: {
        target: "ssh:host=10.0.0.5&user=dev&port=22",
        cause: "Connection timed out (the host did not answer)",
      },
    });
    // The RPC message stays value-free: no host, address or cause.
    const failure = sshRpcFailure(new Error("Verify failed.", { cause: error }), "x");
    expect(failure.message).toBe("Verify failed.");
    expect(failure.ssh?.details?.cause).toBe("Connection timed out (the host did not answer)");
  });

  it("a first dial that cannot reach the host disconnects at once with the cause", async () => {
    for (const [, code] of CODES) {
      const changes: TargetGateChange[] = [];
      const handshake = vi.fn(failing(code));
      const gate = makeTargetGate({
        sleep: async () => undefined,
        handshake,
        onChange: (change) => changes.push(change),
      });
      const started = Date.now();
      await expect(gate.run("listFolders", async () => "x")).rejects.toMatchObject({ code });
      // No reconnect attempts and no wait for the 60 s request deadline.
      expect(handshake).toHaveBeenCalledTimes(1);
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(changes.map((change) => change.phase)).toEqual(["connecting", "disconnected"]);
      expect(changes.at(-1)?.reason).toBe(code);
      // Held briefly: the next request gets the same answer without dialling again.
      await expect(gate.run("listFolders", async () => "x")).rejects.toMatchObject({ code });
      expect(handshake).toHaveBeenCalledTimes(1);
    }
  });

  it("an explicit Reconnect or Connect skips the hold and dials again", async () => {
    let reachable = false;
    const handshake = vi.fn(({ onDispatch }: HandshakeAttempt) => {
      onDispatch();
      return reachable
        ? Promise.resolve()
        : Promise.reject(new SshOwnerClientOwnerError("targetUnreachableTimedOut"));
    });
    const gate = makeTargetGate({ sleep: async () => undefined, handshake });
    await expect(gate.run("listFolders", async () => "x")).rejects.toMatchObject({
      code: "targetUnreachableTimedOut",
    });
    expect(gate.state()).toBe("disconnected");
    // The user turned on the VPN and pressed Reconnect: dialled at once, inside the hold.
    reachable = true;
    await gate.reset();
    expect(handshake).toHaveBeenCalledTimes(2);
    expect(gate.state()).toBe("connected");
    // An explicit Connect verb also runs straight away while the target is held.
    reachable = false;
    gate.connectionLost("transportLost");
    await vi.waitFor(() => expect(gate.state()).toBe("disconnected"));
    const connect = vi.fn(async () => ({ kind: "connection" }));
    await expect(gate.run("connect", connect)).resolves.toEqual({ kind: "connection" });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(gate.state()).toBe("connected");
  });

  it("a lost connection keeps its bounded reconnects, then ends with the unreachable cause", async () => {
    const changes: TargetGateChange[] = [];
    let connected = false;
    const handshake = vi.fn(({ onDispatch }: HandshakeAttempt) => {
      onDispatch();
      if (!connected) {
        connected = true;
        return Promise.resolve();
      }
      return Promise.reject(new SshOwnerClientOwnerError("targetUnreachableNoRoute"));
    });
    const gate = makeTargetGate({
      sleep: async () => undefined,
      handshake,
      onChange: (change) => changes.push(change),
    });
    await expect(gate.run("listFolders", async () => "x")).resolves.toBe("x");
    gate.connectionLost("transportLost");
    await vi.waitFor(() => expect(gate.state()).toBe("disconnected"));
    expect(handshake).toHaveBeenCalledTimes(4);
    expect(changes.filter((change) => change.phase === "reconnecting")).toHaveLength(3);
    expect(changes.at(-1)).toMatchObject({
      phase: "disconnected",
      reason: "targetUnreachableNoRoute",
    });
  });
});
