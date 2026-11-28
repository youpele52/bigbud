import { describe, expect, it } from "vitest";

import { makeSessionTargetConnections } from "./sshOwnerPickerProof.client.session.targetConnection.ts";
import {
  makeTargetGate,
  type TargetGateChange,
} from "./sshOwnerPickerProof.client.session.targetGate.ts";
import type { HandshakeAttempt } from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";
import type { PickerProofOperation } from "./sshOwnerPickerProof.codec.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

/** Verification review, item 3: a host the owner fenced is shown disconnected, not connected. */
const fenced = () => new PickerProofOwnerError("outcomeUnknown");
const codeOf = (error: unknown) => (error as { code?: string }).code;

function gate(handshake: (attempt: HandshakeAttempt) => Promise<unknown>) {
  const changes: TargetGateChange[] = [];
  const instance = makeTargetGate({
    sleep: async () => undefined,
    handshake,
    describeFence: () => Object.assign(fenced(), { message: "A terminal on box did not start" }),
    onChange: (change) => changes.push(change),
  });
  return { gate: instance, changes };
}

describe("a target the owner fenced after an unconfirmed terminal start", () => {
  it("a terminal start answered outcomeUnknown shows the host disconnected until Reconnect", async () => {
    const { gate: g, changes } = gate(async ({ onDispatch }) => onDispatch());
    await g.run("listFolders", async () => "warm");
    const opened = await g
      .run("openProofTerminal", async () => {
        throw fenced();
      })
      .catch((error: unknown) => error);
    expect(codeOf(opened)).toBe("outcomeUnknown");
    expect((opened as Error).message).toContain("box");
    expect(g.state()).toBe("disconnected");
    expect(g.fenced()).toBe(true);
    expect(changes.at(-1)).toMatchObject({ phase: "disconnected", reason: "outcomeUnknown" });
    // Every later request fails fast with the same plain error; nothing is sent.
    let sent = false;
    const later = await g
      .run("listFolders", async () => {
        sent = true;
        return "x";
      })
      .catch((error: unknown) => error);
    expect(later).toBe(opened);
    expect(sent).toBe(false);
    // A manual Reconnect whose handshake passes clears it.
    await g.reset();
    expect(g.state()).toBe("connected");
    expect(g.fenced()).toBe(false);
  });

  it("a dialling read answered with the owner's fence never counts as connected", async () => {
    const { gate: g, changes } = gate(async ({ onDispatch }) => {
      onDispatch();
      throw fenced();
    });
    await g.run("listFolders", async () => "x").catch(() => undefined);
    expect(g.state()).toBe("disconnected");
    expect(changes.some((change) => change.phase === "connected")).toBe(false);
  });

  it("an ambiguous mutation stays that request's own outcome, not the host's", async () => {
    const { gate: g } = gate(async ({ onDispatch }) => onDispatch());
    await g.run("listFolders", async () => "warm");
    await g
      .run("workspaceGit", async () => {
        throw fenced();
      })
      .catch(() => undefined);
    expect(g.state()).toBe("connected");
  });
});

it("a manual Reconnect's handshake is the fenced host's first request again", async () => {
  const sent: string[] = [];
  let fence = true;
  let reaped = false;
  const connections = makeSessionTargetConnections({
    production: true,
    closed: () => false,
    send: async (_targetId, operation: PickerProofOperation, options) => {
      options?.onDispatch?.();
      sent.push(operation.kind);
      // The owner confirms the reap on the first request after the fence was shown.
      if (operation.kind === "listFolders" && fence) {
        if (reaped) fence = false;
        else {
          reaped = true;
          throw fenced();
        }
      }
      return undefined;
    },
  });
  try {
    await connections
      .run("ssh:box", { kind: "listTerminalShells" }, async () => "x")
      .catch(() => undefined);
    // Held while fenced: nothing reaches the owner.
    await connections
      .run("ssh:box", { kind: "listTerminalShells" }, async () => "x")
      .catch(() => undefined);
    expect(sent).toEqual(["listFolders"]);
    await connections.reset("ssh:box");
    expect(sent).toEqual(["listFolders", "listFolders"]);
    await expect(
      connections.run("ssh:box", { kind: "listTerminalShells" }, async () => "ran"),
    ).resolves.toBe("ran");
  } finally {
    connections.stop();
  }
});
