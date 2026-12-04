import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { acquireSshOwnerLaunchGate } from "./sshOwnerProductionClient.attachment.ts";
import {
  currentSshOwnerBootId,
  gateFromEarlierBoot,
  gateWrittenBeforeBoot,
} from "./sshOwnerProductionClient.gateBoot.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function gateDirectory() {
  const root = await mkdtemp(join(tmpdir(), "bigbud-owner-gate-"));
  roots.push(root);
  return join(root, "ssh-owner");
}

describe("SSH owner launch gate", () => {
  it("dates a gate against the current boot, with slack for a gate written right after it", () => {
    const now = 1_000_000_000;
    const uptimeSeconds = 100;
    const boot = now - uptimeSeconds * 1000;
    expect(gateWrittenBeforeBoot(undefined, now, uptimeSeconds)).toBe(false);
    expect(gateWrittenBeforeBoot(boot - 60_000, now, uptimeSeconds)).toBe(true);
    expect(gateWrittenBeforeBoot(boot + 1_000, now, uptimeSeconds)).toBe(false);
    expect(gateWrittenBeforeBoot(boot - 1_000, now, uptimeSeconds)).toBe(false);
  });

  it("decides by boot identifier when both have one, so a clock step never misdates a gate", () => {
    const now = 1_000_000_000;
    // Same boot: live even though the wall clock says it predates the boot.
    expect(gateFromEarlierBoot({ startedAt: 1, bootId: "a" }, "a", now, 100)).toBe(false);
    // Another boot: stale even though the timestamp looks current.
    expect(gateFromEarlierBoot({ startedAt: now, bootId: "a" }, "b", now, 100)).toBe(true);
    // No identifier on either side: the uptime comparison applies.
    expect(gateFromEarlierBoot({ startedAt: 1 }, "b", now, 100)).toBe(true);
    expect(gateFromEarlierBoot({ startedAt: now }, undefined, now, 100)).toBe(false);
  });

  it("records this boot's identifier where the platform has one", async () => {
    const directory = await gateDirectory();
    const release = await acquireSshOwnerLaunchGate(directory, "lock");
    const gate = JSON.parse(await readFile(join(directory, "client.gate"), "utf8")) as {
      bootId?: string;
    };
    expect(gate.bootId).toBe(currentSshOwnerBootId());
    if (process.platform === "darwin" || process.platform === "linux") {
      expect(gate.bootId).toMatch(/\S/u);
    }
    await release();
  });

  it.skipIf(currentSshOwnerBootId() === undefined)(
    "reclaims a gate from another boot even when its PID is alive again",
    async () => {
      const directory = await gateDirectory();
      const first = await acquireSshOwnerLaunchGate(directory, "lock");
      await writeFile(
        join(directory, "client.gate"),
        JSON.stringify({ pid: process.pid, lockFile: "lock", startedAt: Date.now(), bootId: "x" }),
      );
      const second = await acquireSshOwnerLaunchGate(directory, "lock");
      await second();
      await first();
    },
  );

  it("reclaims a gate from before this boot even when its PID is alive again", async () => {
    const directory = await gateDirectory();
    const first = await acquireSshOwnerLaunchGate(directory, "lock");
    // A PID reused after a reboot: alive, but its gate predates this boot.
    await writeFile(
      join(directory, "client.gate"),
      JSON.stringify({ pid: process.pid, lockFile: "lock", startedAt: 1 }),
    );
    const second = await acquireSshOwnerLaunchGate(directory, "lock");
    await second();
    await first();
  });

  it("still refuses a gate held by a live backend of this boot", async () => {
    const directory = await gateDirectory();
    const held = await acquireSshOwnerLaunchGate(directory, "lock");
    await expect(acquireSshOwnerLaunchGate(directory, "lock")).rejects.toMatchObject({
      failure: "second-owner-refused",
    });
    await held();
  });
});
