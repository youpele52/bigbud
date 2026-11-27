import { describe, expect, it, vi } from "vitest";

import { CAPACITY_PAUSE_MAX_MS } from "./sshOwnerPickerProof.client.session.targetGate.codes.ts";
import {
  makeTargetGate,
  type TargetGateChange,
} from "./sshOwnerPickerProof.client.session.targetGate.ts";
import type { HandshakeAttempt } from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

/**
 * `sessionQuota` is a capacity refusal made before anything started (the owner's grant budget
 * or per-target lease cap, or the server's `MaxSessions`), found live on a Linux VM with 16
 * parallel thread commands against a cap of 4. It must not read as a lost connection.
 */
const handshake = ({ onDispatch }: HandshakeAttempt) => {
  onDispatch();
  return Promise.resolve();
};

function gateWith(options: { requestDeadlineMs?: number } = {}) {
  const changes: TargetGateChange[] = [];
  const pauses: number[] = [];
  const gate = makeTargetGate({
    handshake,
    sleep: async (ms) => void pauses.push(ms),
    ...options,
    onChange: (change) => changes.push(change),
  });
  return { gate, pauses, phases: () => changes.map((change) => change.phase) };
}

describe("per-target connection gate: capacity refusals", () => {
  it("runs an unsafe request again once capacity frees up, without a reconnect", async () => {
    const { gate, pauses, phases } = gateWith();
    let refusals = 3;
    const start = vi.fn(async () => {
      if (refusals-- > 0) throw new PickerProofOwnerError("sessionQuota");
      return "ran";
    });
    await expect(gate.run("runThreadShell", start, { replaySafe: false })).resolves.toBe("ran");
    expect(start).toHaveBeenCalledTimes(4);
    expect(pauses).toEqual([100, 200, 400]);
    expect(phases()).toEqual(["connecting", "connected"]);
    expect(gate.state()).toBe("connected");
  });

  it("caps the pause and surfaces the owner's own quota refusal when the deadline runs out", async () => {
    let clock = 0;
    const realNow = Date.now;
    Date.now = () => clock;
    try {
      const { gate, pauses, phases } = gateWith({ requestDeadlineMs: 10_000 });
      const start = vi.fn(async () => {
        clock += 1_000;
        throw new PickerProofOwnerError("sessionQuota");
      });
      await expect(gate.run("runThreadShell", start)).rejects.toMatchObject({
        code: "sessionQuota",
      });
      expect(Math.max(...pauses)).toBe(CAPACITY_PAUSE_MAX_MS);
      expect(phases()).not.toContain("reconnecting");
      expect(gate.state()).toBe("connected");
    } finally {
      Date.now = realNow;
    }
  });
});
