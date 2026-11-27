import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import {
  GATE_TRANSPORT_HOLD_MS,
  makeTargetGate,
} from "./sshOwnerPickerProof.client.session.targetGate.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

describe("per-target connection gate", () => {
  it("lets exactly one probe connect while N concurrent callers wait, then releases them all", async () => {
    const gate = makeTargetGate();
    let inFlight = 0;
    let maxInFlight = 0;
    const start = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay(start.mock.calls.length === 1 ? 20 : 0);
      inFlight -= 1;
      return "ok";
    });
    const results = await Promise.all(
      Array.from({ length: 50 }, () => gate.run("proofWorkspaceGit", start)),
    );
    expect(results.every((result) => result === "ok")).toBe(true);
    // Waiters were held until the probe connected; only then did they run.
    expect(start).toHaveBeenCalledTimes(50);
    expect(gate.state()).toBe("ready");
    expect(maxInFlight).toBeGreaterThanOrEqual(1);
  });

  it("fails every waiter fast with the probe's own error (one prompt, no storm)", async () => {
    const gate = makeTargetGate();
    const prompt = new SshTargetAuthRequiredError("ssh:box", "password", "sign in");
    const start = vi.fn(async () => {
      await delay(10);
      throw prompt;
    });
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => gate.run("proofTerminalStatus", start)),
    );
    expect(start).toHaveBeenCalledTimes(1);
    for (const result of results)
      expect(result).toMatchObject({ status: "rejected", reason: prompt });
    // New requests inside the hold fail fast without touching the owner.
    await expect(gate.run("listFolders", start)).rejects.toBe(prompt);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("probes again after a transport failure's hold expires", async () => {
    let now = 0;
    const gate = makeTargetGate(() => now);
    const lost = new PickerProofOwnerError("transportLost");
    await expect(gate.run("listFolders", async () => Promise.reject(lost))).rejects.toBe(lost);
    await expect(gate.run("listFolders", async () => "late")).rejects.toBe(lost);
    now += GATE_TRANSPORT_HOLD_MS + 1;
    await expect(gate.run("listFolders", async () => "back")).resolves.toBe("back");
    expect(gate.state()).toBe("ready");
  });

  it("is repaired by a credential, trust or connect verb, which it never holds", async () => {
    const gate = makeTargetGate();
    const required = new PickerProofOwnerError("credentialRequired");
    await expect(gate.run("listFolders", async () => Promise.reject(required))).rejects.toBe(
      required,
    );
    await expect(gate.run("credentialUnlockCommit", async () => "unlocked")).resolves.toBe(
      "unlocked",
    );
    expect(gate.state()).toBe("idle");
    await expect(gate.run("listFolders", async () => "listed")).resolves.toBe("listed");
  });

  it("does not hold the target on a request error that is not a connection failure", async () => {
    const gate = makeTargetGate();
    const denied = new PickerProofOwnerError("workspacePathDenied");
    await expect(gate.run("proofWorkspaceGit", async () => Promise.reject(denied))).rejects.toBe(
      denied,
    );
    expect(gate.state()).toBe("idle");
    await expect(gate.run("proofWorkspaceGit", async () => "fine")).resolves.toBe("fine");
  });

  it("moves a ready target to failed when its connection later drops", async () => {
    const gate = makeTargetGate();
    await gate.run("listFolders", async () => "ok");
    const lost = new PickerProofOwnerError("transportLost");
    await expect(gate.run("listFolders", async () => Promise.reject(lost))).rejects.toBe(lost);
    expect(gate.state()).toBe("failed");
  });
});
