import { readFile } from "node:fs/promises";
import path from "node:path";

import { expect, it } from "vitest";

import { record } from "./sshOwnerConnectionStates.live.fixture.ts";
import {
  recordStates,
  sleep,
  vm,
  vmAuths,
  vmConfig,
  vmEnabled,
  withVmOwner,
} from "./sshOwnerConnectionStates.vm.fixture.ts";
import { failureCode, tally, vmOps } from "./sshOwnerConnectionStates.vm.ops.ts";
import {
  listProductionRemoteFolders,
  unlockProductionSshCredential,
} from "./sshOwnerProductionPicker.ts";

/**
 * Phase 7 review findings, live on the VM. The disposable account's login shell sleeps 15 s
 * before running a command that names `BIGBUD_SLOW_LIST_DIR`, so a folder list there times out
 * (10 s) on a perfectly healthy host.
 */
const SLOW = "BIGBUD_SLOW_LIST_DIR";
/** sshd's dial counters (authentications, failures, connections), sessions left out. */
const dials = (log: string) => log.replace(/ sessions=\d+$/u, "");

it.skipIf(!vmEnabled)(
  "R1: a slow list on a healthy key host keeps the master, its terminal and `connected`",
  { timeout: 120_000 },
  async () => {
    await withVmOwner(async () => {
      const states = recordStates("R1");
      const ops = vmOps("key");
      expect(await ops.folders()).toBe("ok");
      const opened = await ops.openPane(70);
      expect(typeof opened).not.toBe("string");
      const auths = vmAuths("key");
      const slow = await listProductionRemoteFolders({
        executionTargetId: ops.id,
        path: path.posix.join(vmConfig!.cwd, SLOW),
      }).then(() => "ok", failureCode);
      // The pane opened before the slow list still echoes; the host never reconnected.
      const after = typeof opened === "string" ? opened : await opened.echo("after");
      const closed = typeof opened === "string" ? opened : await opened.finish();
      const reads = await Promise.all([ops.folders(), ops.gitStatus()]);
      await record({
        kind: "R1",
        slow,
        paneAfterSlowList: after,
        paneClosed: closed,
        reads: tally(reads),
        newAuthentications: vmAuths("key") - auths,
        phases: states.phases("key"),
      });
      states.stop();
      expect(slow).toBe("listTimedOut");
      expect(after).toBe("ok");
      expect(closed).toBe("ok");
      expect(tally(reads)).toEqual({ ok: 2 });
      expect(vmAuths("key") - auths).toBe(0);
      expect(states.phases("key")).toEqual(["connecting", "connected"]);
    });
  },
);

it.skipIf(!vmEnabled)(
  "R2: a silent loss ends a multiplexed shell lease within the master's keepalive bound",
  { timeout: 180_000 },
  async () => {
    await withVmOwner(async () => {
      const ops = vmOps("key");
      expect(await ops.folders()).toBe("ok");
      const shell = ops.threadShell("r2-thread", "r2-done", 50);
      await sleep(1_500);
      vm("blackhole", "on", "key");
      const lost = Date.now();
      await record({ kind: "R2-blackhole" });
      const outcome = await shell;
      const endedMs = Date.now() - lost;
      vm("blackhole", "off", "key");
      await record({ kind: "R2", outcome, endedMs });
      // Keepalive 5 s × 3 on the master ends the lease's mux session (EOF); without it the
      // lease hung until its own 60 s bound (58.5 s measured with the keepalive removed).
      expect(endedMs).toBeLessThan(30_000);
    });
  },
);

it.skipIf(!vmEnabled)(
  "R3: a password host's one master: 6 panes + 4 shells + Git share one budget, no extra dial",
  { timeout: 240_000 },
  async () => {
    const secret = (await readFile(path.join(vmConfig!.keyDir, "password"), "utf8")).trim();
    await withVmOwner(async () => {
      const states = recordStates("R3");
      const ops = vmOps("password");
      const prompt = await ops.folders();
      const unlocked = await unlockProductionSshCredential({
        executionTargetId: ops.id,
        credential: "password",
        secret: Buffer.from(secret, "utf8"),
      }).then(() => "ok", failureCode);
      expect(unlocked).toBe("ok");
      const before = vm("log", "password");
      const panes = ops.terminalsTogether(6, 80, 4_000);
      await sleep(300);
      const shells = Array.from({ length: 4 }, (_, index) =>
        ops.threadShell(`r3-thread-${index}`, `r3-t${index}`, 2),
      );
      const git = [ops.gitStatus(), ops.gitInside(), ops.folders()];
      const [paneResults, shellResults, gitResults] = await Promise.all([
        panes,
        Promise.all(shells),
        Promise.all(git),
      ]);
      const after = vm("log", "password");
      await record({
        kind: "R3",
        prompt,
        panes: tally(paneResults.outcomes),
        panesLive: paneResults.live,
        shells: tally(shellResults),
        git: tally(gitResults),
        sshdBefore: before,
        sshdAfter: after,
        phases: states.phases("password"),
      });
      states.stop();
      expect(paneResults.live).toBe(6);
      expect(tally(paneResults.outcomes)).toEqual({ ok: 6 });
      expect(tally(shellResults)).toEqual({ ok: 4 });
      expect(tally(gitResults)).toEqual({ ok: 3 });
      // Nothing dialled sshd past the one signed-in master: no new connection, no failed auth.
      expect(dials(after)).toBe(dials(before));
    });
  },
);
