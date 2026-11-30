import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { expect, it } from "vitest";

import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { tagDescriptorRuntimeId } from "./sshConnectionStates.ts";
import {
  codeOf,
  dropNetwork,
  enabled,
  record,
  killFixtureOwner,
  startPrivateSshd,
} from "./sshOwnerConnectionStates.live.fixture.ts";
import { LOGIN_PTY_WITNESS, makeTerminalWitnessFilter } from "./sshOwnerTerminalWitness.ts";

/**
 * Phase 7 live run, unsafe work: a mutation in flight during a network drop and during an
 * owner kill must never run twice, and a login PTY's output must show no launch witness.
 * The private sshd allows a PTY here (`PermitTTY yes`, in the job's own config).
 */
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");

it.skipIf(!enabled)(
  "a PTY terminal, then unsafe mutations through a drop and an owner kill: never run twice",
  { timeout: 120_000 },
  async () => {
    const sshd = await startPrivateSshd(`${process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!}-3`, true);
    await withProductionV2Owner(sshd.target, 1, async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const bound = handle.target(tagDescriptorRuntimeId({ ...descriptor }, descriptor.targetId), {
        signal: undefined,
      });
      const trust = await bound.inspectTrust();
      if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
      const id = bound.targetId;
      await bound.listRemoteFolders({ executionTargetId: id, path: cwd });

      // 1. A real login PTY: output arrives, and the launch witness is filtered out of it.
      const reservation = await bound.prepareSshOwnerTerminal({
        cwd,
        threadId: "thread",
        terminalId: "pane",
        cols: 100,
        rows: 30,
        shell: "/bin/sh",
      });
      const opened = await bound.openReservedSshOwnerTerminal(reservation.lease);
      await bound.writeSshOwnerTerminalInput(
        reservation.lease,
        1,
        Buffer.from("echo bb-live-ok\n"),
      );
      let raw = "";
      const deadline = Date.now() + 15_000;
      while (!raw.includes("bb-live-ok\r\n") && Date.now() < deadline) {
        const cut = await bound.replaySshOwnerTerminal(reservation.lease, 0);
        raw = cut.chunks.map((chunk) => text(chunk.data)).join("");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const filter = makeTerminalWitnessFilter();
      const shown = filter.push(raw) + filter.flush();
      await record({
        kind: "pty",
        live: opened.live,
        echoed: shown.includes("bb-live-ok"),
        witnessInRaw: raw.includes(LOGIN_PTY_WITNESS),
        witnessShown: shown.includes(LOGIN_PTY_WITNESS),
      });
      expect(shown).toContain("bb-live-ok");
      expect(shown).not.toContain(LOGIN_PTY_WITNESS);
      await bound.closeSshOwnerTerminal(reservation.lease);

      // 2. An unsafe mutation sent while the network is down: one typed failure, never resent.
      dropNetwork(sshd.configPath);
      setTimeout(() => sshd.start(), 1_500);
      const create = await bound
        .createSshOwnerWorkspaceFile({
          executionTargetId: id,
          workspaceRoot: cwd,
          relativePath: "live-mutation.txt",
          contents: Buffer.from("once\n"),
        } as never)
        .then(() => "ok", codeOf);
      const created = (await readdir(cwd)).filter((name) => name === "live-mutation.txt").length;
      await record({ kind: "unsafe-during-drop", outcome: create, filesCreated: created });
      // Typed and not retried (`outcomeUnknown` closes the session by design: storage fence).
      expect(["ok", "connectionLostNotRetried", "outcomeUnknown", "transportLost"]).toContain(
        create,
      );
      expect(created).toBeLessThanOrEqual(1);
    });
  },
);

it.skipIf(!enabled)(
  "an unsafe mutation in flight when the owner dies is typed, never retried, never run twice",
  { timeout: 120_000 },
  async () => {
    const sshd = await startPrivateSshd(`${process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!}-4`, true);
    await withProductionV2Owner(sshd.target, 1, async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const bound = handle.target(tagDescriptorRuntimeId({ ...descriptor }, descriptor.targetId), {
        signal: undefined,
      });
      const trust = await bound.inspectTrust();
      if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
      const id = bound.targetId;
      // An unsafe mutation in flight when the owner dies: typed, not retried.
      await bound.listRemoteFolders({ executionTargetId: id }).catch(() => undefined);
      const shell = bound
        .runThreadShell({
          workspaceRoot: cwd,
          cwd,
          threadId: "thread",
          command: "sleep 2; echo ran >> live-shell.txt",
          timeoutMs: 20_000,
        } as never)
        .then(() => "ok", codeOf);
      await new Promise((resolve) => setTimeout(resolve, 500));
      killFixtureOwner(process.env.BIGBUD_TEST_SSH_OWNER_BIN!);
      const outcome = await shell;
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const runs = await readFile(path.join(cwd, "live-shell.txt"), "utf8").then(
        (content) => content.split("\n").filter((line) => line === "ran").length,
        () => 0,
      );
      await record({ kind: "unsafe-owner-killed", outcome, remoteRuns: runs });
      expect(["connectionLostNotRetried", "outcomeUnknown"]).toContain(outcome);
      expect(runs).toBeLessThanOrEqual(1);
    });
  },
);
