import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { NativeDirectSshTerminalRefusedError } from "../terminal-host/localTerminalHost.directSsh.owner.port.ts";
import { findTerminalHostLimitError } from "../terminal/Layers/Manager.hostLimit.ts";
import { NativeSshPtyHostLostError, PtySpawnError } from "../terminal/Services/PTY.ts";
import type { DispatchRecord } from "./sshOwnerClient.client.session.bind.ts";
import { markUnsent } from "./sshOwnerClient.client.session.queue.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.client.ts";
import type { SshOwnerTargetDescriptor } from "./sshOwnerProductionClient.launch.ts";
import {
  noteSshOwnerProductionLost,
  resetSshOwnerProductionOwnerForTest,
  type SshOwnerProductionRegistration,
} from "./sshOwnerProductionRegistry.ts";
import { makeProductionTerminalPort } from "./sshOwnerProductionTerminal.ts";
import { makeLazySshOwnerProductionTerminal } from "./sshOwnerProductionTerminal.lazy.ts";

/**
 * Found live on a Linux VM: a pane opened while the owner respawned (about 1 s) failed "terminal
 * host was lost; its pane stays reserved", because a missing owner was host loss even for a
 * pane with no lease yet. A new pane's reservation now waits for the respawned owner (as Files
 * and Git do); an existing pane keeps host-loss semantics.
 */
const target = "ssh:host=10.0.0.5&user=dev&transport=direct-ssh";
const epoch = new Uint8Array(32).fill(1);
const generation = new Uint8Array(32).fill(2);

type Prepare = (dispatches: DispatchRecord | undefined) => Promise<unknown>;

function registration(prepare: Prepare) {
  let next = 10;
  const prepareSshOwnerTerminal = vi.fn();
  const value = {
    handle: {
      target: vi.fn((_: unknown, binding: { dispatches?: DispatchRecord }) => ({
        prepareSshOwnerTerminal: (input: unknown) => {
          prepareSshOwnerTerminal(input);
          return prepare(binding.dispatches).then(() => ({
            lease: new Uint8Array(32).fill(next++),
            ownerEpoch: epoch,
            targetGeneration: generation,
          }));
        },
        proofTerminalStatus: async (lease: Uint8Array) => ({
          lease,
          pid: 7,
          live: true,
          sample: new Uint8Array(),
          birthGeneration: generation,
        }),
      })),
      ownerEpoch: epoch,
      state: () => "open",
    },
    descriptorFor: vi.fn(async () => ({ targetId: target }) as SshOwnerTargetDescriptor),
  } as unknown as SshOwnerProductionRegistration;
  return { value, prepareSshOwnerTerminal };
}

const pane = {
  pane: { threadId: "thread", terminalId: "pane" },
  targetId: target,
  cwd: "/home/dev/work",
  cols: 80,
  rows: 24,
};
const signal = () => new AbortController().signal;
const ok: Prepare = async () => undefined;

afterEach(() => resetSshOwnerProductionOwnerForTest());

it("a new pane opened during an owner respawn waits for the new owner and reserves once", async () => {
  const next = registration(ok);
  let current: SshOwnerProductionRegistration | undefined;
  noteSshOwnerProductionLost();
  setTimeout(() => (current = next.value), 40);
  const port = makeProductionTerminalPort(() => current);
  const binding = await port.prepareOpen(pane, signal());
  expect(binding.ownerEpoch).toBe(Buffer.from(epoch).toString("hex"));
  expect(next.prepareSshOwnerTerminal).toHaveBeenCalledTimes(1);
});

it("a reservation refused unsent by a closing owner runs once on the respawned owner", async () => {
  const closing = registration(async () => Promise.reject(markUnsent(lostError())));
  const next = registration(ok);
  let current: SshOwnerProductionRegistration | undefined = closing.value;
  setTimeout(() => (current = next.value), 40);
  const port = makeProductionTerminalPort(() => current);
  await expect(port.prepareOpen(pane, signal())).resolves.toMatchObject({ targetId: target });
  expect(next.prepareSshOwnerTerminal).toHaveBeenCalledTimes(1);
});

it("a reservation that reached a lost owner is not repeated; it is refused typed", async () => {
  const lost = registration(async (dispatches) => {
    if (dispatches) dispatches.unsafe = true;
    throw lostError();
  });
  const next = registration(ok);
  let current: SshOwnerProductionRegistration | undefined = lost.value;
  setTimeout(() => (current = next.value), 20);
  const port = makeProductionTerminalPort(() => current);
  await expect(port.prepareOpen(pane, signal())).rejects.toBeInstanceOf(
    NativeDirectSshTerminalRefusedError,
  );
  expect(next.prepareSshOwnerTerminal).not.toHaveBeenCalled();
});

it("once reserved, a pane keeps host-loss semantics while the owner is away", async () => {
  const live = registration(ok);
  let current: SshOwnerProductionRegistration | undefined = live.value;
  const port = makeProductionTerminalPort(() => current);
  const binding = await port.prepareOpen(pane, signal());
  current = undefined;
  noteSshOwnerProductionLost();
  // Its reservation lived on the lost owner: opening it is host loss, never a new reservation.
  await expect(port.open(pane, binding, signal())).rejects.toBeInstanceOf(
    NativeSshPtyHostLostError,
  );
  expect(live.prepareSshOwnerTerminal).toHaveBeenCalledTimes(1);
});

it("a full host is a plain, typed refusal; no owner at all fails at once", async () => {
  const full = registration(async () => {
    throw new SshOwnerClientOwnerError("terminalLimit");
  });
  const port = makeProductionTerminalPort(() => full.value);
  const refusal = await port.prepareOpen(pane, signal()).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(NativeDirectSshTerminalRefusedError);
  expect(refusal).toMatchObject({ code: "sshTerminalLimit" });
  expect((refusal as Error).message).toContain("Close a terminal to open another");
  // The manager turns it into the app's terminal-limit dialog (no eviction candidate).
  const spawnError = new PtySpawnError({
    adapter: "native-ssh-owner",
    message: "x",
    cause: refusal,
  });
  expect(findTerminalHostLimitError(spawnError)).toMatchObject({ limit: 0, liveCount: 0 });
  const started = Date.now();
  const none = makeProductionTerminalPort(() => undefined);
  await expect(none.prepareOpen(pane, signal())).rejects.toBeInstanceOf(
    NativeDirectSshTerminalRefusedError,
  );
  expect(Date.now() - started).toBeLessThan(500);
});

function lostError() {
  return new SshOwnerClientOwnerError("ownerUnavailable");
}

it("the app's lazy composition keeps serving a new pane's folder probe across a respawn", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-lazy-respawn-"));
  try {
    const artifactPath = join(dir, "owner");
    await writeFile(artifactPath, "fixture");
    const probe = vi.fn(async () => "/home/dev/work");
    const owner = {
      handle: {
        target: () => ({ probeSshOwnerTerminalCwd: probe }),
        ownerEpoch: epoch,
        state: () => "open",
        artifactPath,
      },
      descriptorFor: async () => ({ targetId: target }) as SshOwnerTargetDescriptor,
    } as unknown as SshOwnerProductionRegistration;
    let current: SshOwnerProductionRegistration | undefined = owner;
    const lazy = makeLazySshOwnerProductionTerminal({
      read: () => current,
      owners: () => ({}) as never,
      targets: async () => [],
    });
    const input = { executionTargetId: target, cwd: "/home/dev/work", home: false };
    await expect(lazy.cwdOwner.probeCwd(input, signal())).resolves.toMatchObject({
      cwd: "/home/dev/work",
    });
    current = undefined;
    noteSshOwnerProductionLost();
    setTimeout(() => (current = owner), 40);
    await expect(lazy.cwdOwner.probeCwd(input, signal())).resolves.toMatchObject({
      cwd: "/home/dev/work",
    });
    expect(probe).toHaveBeenCalledTimes(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
