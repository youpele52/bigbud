import { readFile } from "node:fs/promises";
import path from "node:path";

import { expect, it } from "vitest";

import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { tagDescriptorRuntimeId } from "./sshConnectionStates.ts";
import {
  codeOf,
  enabled,
  record,
  startPrivateSshd,
} from "./sshOwnerConnectionStates.live.fixture.ts";

/**
 * Phase 7 live run (see `sshOwnerConnectionStates.live.fixture.ts`): a key target's work rides
 * its one verified master. On the Linux VM one burst opened 73 separately authenticated SSH
 * connections for a key target, while password targets authenticated once. This counts sshd's
 * own `Accepted publickey` lines for a mixed burst with 8 terminals open at once on one host.
 */
const authentications = async (log: string) =>
  (await readFile(log, "utf8").catch(() => ""))
    .split("\n")
    .filter((line) => line.includes("Accepted publickey")).length;

it.skipIf(!enabled)(
  "a key target's burst and 8 concurrent terminals authenticate a handful of times, not per request",
  { timeout: 120_000 },
  async () => {
    const dir = `${process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!}-auth`;
    const log = path.join(dir, "sshd.log");
    const sshd = await startPrivateSshd(dir, true, log);
    await withProductionV2Owner(sshd.target, 1, async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const bound = handle.target(tagDescriptorRuntimeId({ ...descriptor }, descriptor.targetId), {
        signal: undefined,
      });
      const trust = await bound.inspectTrust();
      if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
      const id = bound.targetId;
      // The first list opens the target's master (one authentication).
      await bound.listRemoteFolders({ executionTargetId: id, path: cwd });
      const before = await authentications(log);

      const work = Array.from({ length: 36 }, (_, index) => {
        switch (index % 3) {
          case 0:
            return () =>
              bound.probeSshOwnerWorkspaceReadiness({
                executionTargetId: id,
                workspaceRoot: cwd,
              } as never);
          case 1:
            return () =>
              bound.createSshOwnerWorkspaceFile({
                executionTargetId: id,
                workspaceRoot: cwd,
                relativePath: `auth-${index}.txt`,
                contents: Buffer.from("once\n"),
              } as never);
          default:
            return () => bound.listTerminalShells();
        }
      });
      // Eight terminals open at the same time on one host, each its own lease.
      const panes = Array.from({ length: 8 }, (_, index) => async () => {
        const reservation = await bound.prepareSshOwnerTerminal({
          cwd,
          threadId: "thread",
          terminalId: `pane-${index}`,
          cols: 80,
          rows: 24,
          shell: "/bin/sh",
        });
        return bound.openReservedSshOwnerTerminal(reservation.lease).then(() => reservation.lease);
      });
      const started = Date.now();
      const [results, opened] = await Promise.all([
        Promise.allSettled(work.map((call) => call())),
        Promise.allSettled(panes.map((call) => call())),
      ]);
      const leases = opened.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const echoes = await Promise.allSettled(
        leases.map((lease, index) =>
          bound.writeSshOwnerTerminalInput(lease, 1, Buffer.from(`echo pane-${index}\n`)),
        ),
      );
      const closed = await Promise.allSettled(
        leases.map((lease) => bound.closeSshOwnerTerminal(lease)),
      );
      const ms = Date.now() - started;
      const during = (await authentications(log)) - before;
      const failures = [...results, ...opened, ...echoes, ...closed]
        .filter((result) => result.status === "rejected")
        .map((result) => codeOf((result as PromiseRejectedResult).reason));
      await record({
        kind: "auth-burst",
        requests: work.length,
        terminals: leases.length,
        authenticationsBeforeBurst: before,
        authenticationsDuringBurst: during,
        failures,
        ms,
      });
      expect(failures).toEqual([]);
      expect(leases.length).toBe(8);
      // One master carries the burst; only terminals past its session budget (8 long-lived
      // sessions, `master_budget.rs`) dial their own connection.
      expect(during).toBeLessThanOrEqual(4);
    });
  },
);
