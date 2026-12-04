import { readdir } from "node:fs/promises";

import { expect, it } from "vitest";

import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { isUnsentOwnerError } from "./sshOwnerClient.client.session.queue.ts";
import {
  subscribeSshConnectionStates,
  tagDescriptorRuntimeId,
  type SshConnectionStateEvent,
} from "./sshConnectionStates.ts";
import {
  codeOf,
  dropNetwork,
  enabled,
  record,
  killFixtureOwner,
  startPrivateSshd,
} from "./sshOwnerConnectionStates.live.fixture.ts";

/** Phase 7 live run (see `sshOwnerConnectionStates.live.fixture.ts`): parallel work and drops. */
it.skipIf(!enabled)(
  "serves parallel work with no spurious errors, then reconnects after a network drop",
  { timeout: 120_000 },
  async () => {
    const sshd = await startPrivateSshd(process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!, true);
    const configPath = sshd.configPath;
    await withProductionV2Owner(sshd.target, 1, async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const states: SshConnectionStateEvent[] = [];
      const stop = subscribeSshConnectionStates((event) => {
        states.push(event);
        void record({
          kind: "state",
          phase: event.phase,
          reason: event.reason,
          attempt: event.attempt,
        });
      });
      const bound = handle.target(tagDescriptorRuntimeId({ ...descriptor }, descriptor.targetId), {
        signal: undefined,
      });
      const trust = await bound.inspectTrust();
      if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);

      // 1. ~50 mixed parallel requests on one target: all succeed, none refused for concurrency.
      const id = bound.targetId;
      const mixed = Array.from({ length: 48 }, (_, index) => {
        switch (index % 4) {
          case 0:
            return () => bound.listRemoteFolders({ executionTargetId: id, path: cwd });
          case 1:
            return () => bound.listTerminalShells();
          case 2:
            return () =>
              bound.probeSshOwnerWorkspaceReadiness({
                executionTargetId: id,
                workspaceRoot: cwd,
              } as never);
          default:
            return () => bound.listRemoteFolders({ executionTargetId: id });
        }
      });
      const started = Date.now();
      // Unsafe work in the same burst: six exclusive file creates and one terminal session.
      const creates = Array.from(
        { length: 6 },
        (_, index) => () =>
          bound.createSshOwnerWorkspaceFile({
            executionTargetId: id,
            workspaceRoot: cwd,
            relativePath: `burst-${index}.txt`,
            contents: Buffer.from("once\n"),
          } as never),
      );
      const terminal = async () => {
        const reservation = await bound.prepareSshOwnerTerminal({
          cwd,
          threadId: "thread",
          terminalId: "burst",
          cols: 80,
          rows: 24,
          shell: "/bin/sh",
        });
        await bound.openReservedSshOwnerTerminal(reservation.lease);
        await bound.writeSshOwnerTerminalInput(reservation.lease, 1, Buffer.from("echo burst\n"));
        await bound.closeSshOwnerTerminal(reservation.lease);
      };
      const results = await Promise.allSettled(
        [...mixed, ...creates, terminal].map((call) => call()),
      );
      const files = (await readdir(cwd)).filter((name) => /^burst-\d\.txt$/u.test(name));
      await record({ kind: "burst-mutations", filesCreated: files.length });
      expect(files.length).toBe(6);
      const failures = results.filter((result) => result.status === "rejected");
      await record({
        kind: "parallel",
        requests: results.length,
        failures: failures.map((failure) => codeOf((failure as PromiseRejectedResult).reason)),
        ms: Date.now() - started,
      });
      expect(failures.map((failure) => codeOf((failure as PromiseRejectedResult).reason))).toEqual(
        [],
      );

      // 2. Network drop while a read is in flight, then the host comes back.
      dropNetwork(configPath);
      await record({ kind: "drop" });
      setTimeout(() => {
        sshd.start();
        void record({ kind: "restore" });
      }, 1_500);
      const afterDrop = await bound
        .listRemoteFolders({ executionTargetId: id, path: cwd })
        .then(() => "ok", codeOf);
      await record({ kind: "read-after-drop", outcome: afterDrop });
      const phases = states.map((state) => state.phase);
      await record({ kind: "phases", phases });
      expect(afterDrop).toBe("ok");
      expect(phases).toContain("connected");
      stop();
    });
  },
);

it.skipIf(!enabled)(
  "gives up after three reconnect attempts, then recovers on a manual Reconnect; owner loss is typed unsent",
  { timeout: 120_000 },
  async () => {
    const sshd = await startPrivateSshd(`${process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!}-2`);
    await withProductionV2Owner(sshd.target, 1, async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const phases: string[] = [];
      const stop = subscribeSshConnectionStates((event) => {
        phases.push(event.phase);
        void record({
          kind: "state2",
          phase: event.phase,
          reason: event.reason,
          attempt: event.attempt,
        });
      });
      const bound = handle.target(tagDescriptorRuntimeId({ ...descriptor }, descriptor.targetId), {
        signal: undefined,
      });
      const trust = await bound.inspectTrust();
      if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
      const id = bound.targetId;
      await bound.listRemoteFolders({ executionTargetId: id, path: cwd });

      dropNetwork(sshd.configPath);
      const down = await bound
        .listRemoteFolders({ executionTargetId: id })
        .then(() => "ok", codeOf);
      // Fail fast while disconnected: nothing is sent.
      const t0 = Date.now();
      const fast = await bound.listTerminalShells().then(() => "ok", codeOf);
      await record({ kind: "exhausted", down, fast, fastMs: Date.now() - t0, phases });
      expect(phases.at(-1)).toBe("disconnected");
      expect(Date.now() - t0).toBeLessThan(200);

      sshd.start();
      await new Promise((resolve) => setTimeout(resolve, 500));
      bound.resetConnection?.();
      const back = await bound
        .listRemoteFolders({ executionTargetId: id })
        .then(() => "ok", codeOf);
      await record({ kind: "manual-reconnect", back, last: phases.at(-1) });
      expect(back).toBe("ok");

      // Owner loss: the session closes; the next request is refused typed and never sent.
      killFixtureOwner(process.env.BIGBUD_TEST_SSH_OWNER_BIN!);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const lost = await bound.listRemoteFolders({ executionTargetId: id }).then(
        () => "ok",
        (error: unknown) => ({ code: codeOf(error), unsent: isUnsentOwnerError(error) }),
      );
      await record({ kind: "owner-killed", lost });
      expect(lost).toEqual({ code: "ownerUnavailable", unsent: true });
      stop();
    });
  },
);
