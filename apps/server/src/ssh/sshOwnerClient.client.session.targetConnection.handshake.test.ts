import { afterEach, expect, it } from "vitest";

import {
  recordSshRuntimeTarget,
  resetSshConnectionStatesForTest,
  subscribeSshConnectionStates,
} from "./sshConnectionStates.ts";
import { makeSessionTargetConnections } from "./sshOwnerClient.client.session.targetConnection.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

afterEach(() => resetSshConnectionStatesForTest());

/**
 * Found live on a Linux VM with the host's packets silently dropped: the handshake's dialling
 * read timed out (`listTimedOut`), the gate took that as an answer and showed the host
 * `connected` five times in a 145 s outage. A timed-out dial is a transport failure.
 */
it("a handshake whose dial times out is not connected: it reconnects, then disconnects", async () => {
  recordSshRuntimeTarget("box", "ssh:box");
  const phases: string[] = [];
  const stop = subscribeSshConnectionStates((event) => phases.push(event.phase));
  let started = 0;
  const connections = makeSessionTargetConnections({
    production: true,
    closed: () => false,
    send: async (_targetId, operation, options) => {
      options?.onDispatch?.();
      if (operation.kind === "listFolders") throw new SshOwnerClientOwnerError("listTimedOut");
      return undefined;
    },
  });
  try {
    const outcome = await connections
      .run("box", { kind: "listTerminalShells" }, async () => {
        started += 1;
        return "ran";
      })
      .catch((error: unknown) => (error as { code?: string }).code);
    expect(outcome).toBe("connectionTimedOut");
    expect(started).toBe(0);
    expect(phases).not.toContain("connected");
    expect(phases.at(-1)).toBe("disconnected");
  } finally {
    connections.stop();
    stop();
  }
}, 20_000);

/**
 * Found live on the Linux VM (S3): during a silent loss a caller's folder list failed with its
 * own `listTimedOut`. A list is replay-safe and its timeout is no answer from the host, so it
 * now waits behind the reconnect barrier and runs again within its deadline.
 */
it("a folder list that times out in a silent loss waits for the reconnect and runs again", async () => {
  recordSshRuntimeTarget("box", "ssh:box");
  const phases: string[] = [];
  const stop = subscribeSshConnectionStates((event) => phases.push(event.phase));
  let networkUp = true;
  const connections = makeSessionTargetConnections({
    production: true,
    closed: () => false,
    send: async (_targetId, operation, options) => {
      options?.onDispatch?.();
      if (operation.kind === "listFolders" && !networkUp)
        throw new SshOwnerClientOwnerError("listTimedOut");
      // The liveness ping over the (lost) master misses too.
      if (operation.kind === "listTerminalShells" && !networkUp)
        throw new SshOwnerClientOwnerError("transportLost");
      return undefined;
    },
  });
  try {
    await connections.run("box", { kind: "listTerminalShells" }, async () => "ready");
    networkUp = false;
    // The network returns before the first reconnect attempt (0.5 s), after the ping missed.
    setTimeout(() => (networkUp = true), 200);
    let runs = 0;
    const listed = await connections.run("box", { kind: "listFolders" }, async () => {
      runs += 1;
      if (!networkUp) throw new SshOwnerClientOwnerError("listTimedOut");
      return "listed";
    });
    expect(listed).toBe("listed");
    expect(runs).toBe(2);
    expect(phases).toContain("reconnecting");
    expect(phases.at(-1)).toBe("connected");
  } finally {
    connections.stop();
    stop();
  }
}, 20_000);

/**
 * Review finding: a slow but healthy listing (`listTimedOut`) flipped a connected host to
 * `reconnecting`. A list timeout is a loss only when a liveness ping also misses.
 */
it("a slow folder list on a host that still answers keeps the host connected", async () => {
  recordSshRuntimeTarget("box", "ssh:box");
  const phases: string[] = [];
  const stop = subscribeSshConnectionStates((event) => phases.push(event.phase));
  const pings: string[] = [];
  const connections = makeSessionTargetConnections({
    production: true,
    closed: () => false,
    send: async (_targetId, operation, options) => {
      options?.onDispatch?.();
      pings.push(operation.kind);
      return undefined;
    },
  });
  try {
    await connections.run("box", { kind: "listTerminalShells" }, async () => "ready");
    let runs = 0;
    const outcome = await connections
      .run("box", { kind: "listFolders" }, async () => {
        runs += 1;
        throw new SshOwnerClientOwnerError("listTimedOut");
      })
      .catch((error: unknown) => (error as { code?: string }).code);
    expect(outcome).toBe("listTimedOut");
    expect(runs).toBe(1);
    expect(pings.at(-1)).toBe("listTerminalShells");
    expect(phases).not.toContain("reconnecting");
    expect(phases.at(-1)).toBe("connected");
  } finally {
    connections.stop();
    stop();
  }
}, 20_000);

/** Review round 3 (finding 5): a dial under way answers at once; the handshake polls it. */
it("a handshake polls a dial that is still under way and connects when it is ready", async () => {
  recordSshRuntimeTarget("box", "ssh:box");
  const phases: string[] = [];
  const stop = subscribeSshConnectionStates((event) => phases.push(event.phase));
  let polls = 0;
  const connections = makeSessionTargetConnections({
    production: true,
    closed: () => false,
    send: async (_targetId, operation, options) => {
      options?.onDispatch?.();
      if (operation.kind === "listFolders" && ++polls < 3)
        throw new SshOwnerClientOwnerError("targetConnecting");
      return undefined;
    },
  });
  try {
    expect(await connections.run("box", { kind: "listTerminalShells" }, async () => "ran")).toBe(
      "ran",
    );
    expect(polls).toBe(3);
    expect(phases).toEqual(["connecting", "connected"]);
  } finally {
    connections.stop();
    stop();
  }
}, 20_000);
