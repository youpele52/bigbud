import { describe, expect, it } from "vitest";

import { isUnsentOwnerError } from "./sshOwnerPickerProof.client.session.queue.ts";
import {
  ENTRY_EVICT_MS,
  HEARTBEAT_IDLE_MS,
  makeSessionTargetConnections,
} from "./sshOwnerPickerProof.client.session.targetConnection.ts";
import { HEARTBEAT_INTERVAL_MS } from "./sshOwnerPickerProof.client.session.heartbeat.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

/** The session was lost (owner exit) while a request was on the pipe. */
function lostSession() {
  const connections = makeSessionTargetConnections({
    production: false,
    closed: () => true,
    send: async () => undefined,
  });
  const runLost = (operation: Parameters<typeof connections.run>[1]) =>
    connections.run("box", operation, async () => {
      throw new PickerProofOwnerError("ownerUnavailable");
    });
  return { runLost };
}

describe("requests lost with their owner session", () => {
  it("marks a replay-safe read for one run on the respawned owner", async () => {
    const error = await lostSession()
      .runLost({ kind: "listFolders" })
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "ownerUnavailable" });
    expect(isUnsentOwnerError(error)).toBe(true);
  });

  it("fails anything else once, typed, and never resends it", async () => {
    for (const operation of [
      {
        kind: "proofTerminalInput",
        lease: new Uint8Array(32),
        sequence: 1,
        data: Uint8Array.of(1),
      },
      { kind: "proofWorkspaceGit", action: "stagePaths", workspaceRoot: "/srv/app" },
    ] as const) {
      const error = await lostSession()
        .runLost(operation as never)
        .catch((cause: unknown) => cause);
      expect(error).toMatchObject({ code: "connectionLostNotRetried" });
      expect(isUnsentOwnerError(error)).toBe(false);
    }
  });

  it("keeps a git status read replay-safe", async () => {
    const error = await lostSession()
      .runLost({
        kind: "proofWorkspaceGit",
        action: "statusPorcelainV2",
        workspaceRoot: "/srv",
      } as never)
      .catch((cause: unknown) => cause);
    expect(isUnsentOwnerError(error)).toBe(true);
  });

  it("stops pinging an idle target, then forgets it", async () => {
    let now = 0;
    const sent: string[] = [];
    const connections = makeSessionTargetConnections({
      production: true,
      closed: () => false,
      now: () => now,
      send: async (_targetId, operation, options) => {
        options?.onDispatch?.();
        sent.push(operation.kind);
        return undefined;
      },
    });
    await connections.run("box", { kind: "listFolders" }, async () => "listed");
    connections.stop(); // drive sweeps by hand
    sent.length = 0;
    now += HEARTBEAT_INTERVAL_MS;
    connections.sweepForTest();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sent).toEqual(["listTerminalShells"]); // a recent target is pinged
    sent.length = 0;
    now += HEARTBEAT_IDLE_MS;
    connections.sweepForTest();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sent).toEqual([]); // idle: no more pings
    now += ENTRY_EVICT_MS;
    connections.sweepForTest();
    expect(connections.size()).toBe(0);
  });
});
