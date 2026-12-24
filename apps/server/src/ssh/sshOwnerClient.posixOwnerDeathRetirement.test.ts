import { execFile } from "node:child_process";
import { lstat, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { Effect } from "effect";
import { expect, it, vi } from "vitest";

import { startSshOwnerClientOwner } from "./sshOwnerClient.client.ts";
import {
  picker,
  sshOwnerClientOptedIn,
  proofOptions,
  storageScope,
} from "./sshOwnerPickerProof.integration.testUtils.ts";
import { makeLoopbackPickerFixture } from "./sshPicker.loopback.fixture.ts";

const record = async (root: string, name: string) => {
  const text = await readFile(path.join(root, name), "utf8");
  const value = (key: string) => new RegExp(`^${key}=(.+)$`, "m").exec(text)?.[1];
  return {
    state: value("state"),
    pid: Number(value("pid")),
    start: value("start"),
    namespace: value("namespace"),
  };
};

/** The owner's watchdog for exactly this master (`owner_death.rs`). */
const watchdogOf = async (masterPid: number) => {
  const { stdout } = await promisify(execFile)("/usr/bin/pgrep", [
    "-f",
    `bigbud-master-guard ${masterPid}$`,
  ]);
  const pids = stdout.trim().split("\n").map(Number);
  if (pids.length !== 1 || !(pids[0]! > 1)) throw new Error("Expected exactly one master watchdog");
  return pids[0]!;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.skipIf(process.platform !== "darwin" || !sshOwnerClientOptedIn)(
  "refuses a replacement on the exact live master after owner death without touching it",
  async () => {
    const fixture = await makeLoopbackPickerFixture();
    let masterPid: number | undefined;
    let watchdogPid: number | undefined;
    try {
      const options = await proofOptions(fixture, undefined, false, true);
      await writeFile(fixture.knownHosts, `${fixture.host} ${fixture.hostPublicKey}\n`, {
        mode: 0o600,
      });
      await fixture.start();
      await storageScope(path.join(fixture.root, "owner-retirement.sqlite"), (sql) =>
        Effect.gen(function* () {
          const start = () =>
            startSshOwnerClientOwner({ ...options, posixPickerMaster: true, sql });
          const original = yield* Effect.acquireRelease(Effect.promise(start), (owner) =>
            Effect.promise(() => owner.close()),
          );
          const writer = sql<{ writer_epoch: string }>`SELECT writer_epoch FROM ssh_owner_writer`;
          const [oldWriter] = yield* writer;
          yield* Effect.promise(async () => {
            await expect(picker(original, fixture)()).resolves.toMatchObject({
              path: fixture.folder,
            });
            await vi.waitFor(() => expect(fixture.acceptedPublicKeys()).toBe(1));
          });
          const entries = yield* Effect.promise(() => readdir(fixture.root));
          const lease = entries.find((entry) => /^bbcm-[A-Za-z0-9]{12}$/.test(entry));
          if (!lease) throw new Error("Expected the live master lease");
          const socket = path.join(fixture.root, lease, "s");
          const inode = (yield* Effect.promise(() => lstat(socket))).ino;
          const intent = yield* Effect.promise(() => record(fixture.root, "owner.retirement"));
          const masterName = entries.find((entry) => entry.startsWith("owner.retirement.master."));
          if (!masterName) throw new Error("Expected a per-instance master record");
          const master = yield* Effect.promise(() => record(fixture.root, masterName));
          expect(intent.state).toBe("bound");
          expect(master.state).toBe("bound");
          expect(master.pid).toBeGreaterThan(0);
          expect(master.start).not.toBe("0");
          masterPid = master.pid;
          const starts = fixture.connectionStarts();

          // The watchdog normally ends the master with its owner. Freeze it, so this proves
          // the second line of defence: a master that outlived its owner is never adopted.
          watchdogPid = yield* Effect.promise(() => watchdogOf(master.pid));
          process.kill(watchdogPid, "SIGSTOP");

          yield* Effect.promise(() => original.killForTest());
          yield* Effect.promise(async () => {
            // The lease and the journal both exist; the replacement must not
            // adopt, signal, connect to or unlink either of them.
            await expect(start().then((unexpected) => unexpected.close())).rejects.toMatchObject({
              code: expect.stringMatching(/^(?:ownerUnavailable|ownerRetirementUnverified)$/),
            });
            expect(fixture.connectionStarts()).toBe(starts);
            expect((await lstat(socket)).ino).toBe(inode);
            expect(alive(master.pid)).toBe(true);
            expect((await record(fixture.root, masterName)).pid).toBe(master.pid);
          });

          // Move the residual lease aside. The live exact master record alone
          // must still refuse, proving the journal is independently binding.
          yield* Effect.promise(() =>
            rename(path.join(fixture.root, lease), path.join(fixture.root, "moved-lease")),
          );
          yield* Effect.promise(async () => {
            await expect(start().then((unexpected) => unexpected.close())).rejects.toMatchObject({
              code: "ownerRetirementUnverified",
            });
            expect(fixture.connectionStarts()).toBe(starts);
            expect(alive(master.pid)).toBe(true);
            expect((await record(fixture.root, masterName)).pid).toBe(master.pid);
          });
          expect(yield* writer).toEqual([oldWriter]);
        }).pipe(Effect.scoped),
      );
    } finally {
      if (watchdogPid !== undefined && alive(watchdogPid)) process.kill(watchdogPid, "SIGKILL");
      if (masterPid !== undefined && alive(masterPid)) {
        process.kill(masterPid, "SIGKILL");
        await vi.waitFor(() => expect(alive(masterPid!)).toBe(false));
      }
      await fixture.dispose();
    }
  },
  120_000,
);
