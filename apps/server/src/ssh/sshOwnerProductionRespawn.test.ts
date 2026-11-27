import { describe, expect, it } from "vitest";

import { classifySshOwnerStderrLine } from "./sshOwnerDiagnostics.ts";
import { makeSshOwnerRespawn, type SshOwnerRespawnTimers } from "./sshOwnerProductionRespawn.ts";

function manualTimers() {
  const queued: { run: () => void; ms: number; cleared: boolean }[] = [];
  const timers: SshOwnerRespawnTimers = {
    set: (run, ms) => {
      const entry = { run, ms, cleared: false };
      queued.push(entry);
      return entry;
    },
    clear: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    },
  };
  const fire = () => {
    const entry = queued.shift();
    if (entry && !entry.cleared) entry.run();
    return entry?.ms;
  };
  return { timers, queued, fire };
}

describe("SSH owner respawn", () => {
  it("re-boots after a loss with backoff until an owner opens, then resets", () => {
    const { timers, queued, fire } = manualTimers();
    let boots = 0;
    const respawn = makeSshOwnerRespawn({ boot: () => (boots += 1), delaysMs: [1, 2, 3], timers });
    respawn.failed();
    expect(queued).toHaveLength(0);
    respawn.lost();
    respawn.lost();
    expect(queued).toHaveLength(1);
    expect(fire()).toBe(1);
    respawn.failed();
    expect(fire()).toBe(2);
    respawn.failed();
    expect(fire()).toBe(3);
    respawn.failed();
    expect(fire()).toBe(3);
    expect(boots).toBe(4);
    respawn.opened();
    respawn.failed();
    expect(queued).toHaveLength(0);
    respawn.lost();
    expect(fire()).toBe(1);
    expect(boots).toBe(5);
  });

  it("never boots again after dispose", () => {
    const { timers, fire } = manualTimers();
    let boots = 0;
    const respawn = makeSshOwnerRespawn({ boot: () => (boots += 1), delaysMs: [1], timers });
    respawn.lost();
    respawn.dispose();
    fire();
    respawn.lost();
    expect(boots).toBe(0);
  });
});

const bytes = (text: string) => Buffer.from(text);

describe("SSH owner stderr classification", () => {
  it("keeps only fixed owner messages and event names", () => {
    expect(classifySshOwnerStderrLine(bytes("ssh owner exit watchdog unavailable"))).toBe(
      "ssh owner exit watchdog unavailable",
    );
    expect(
      classifySshOwnerStderrLine(
        bytes(JSON.stringify({ event: "ssh_owner_alias_policy_rejected", location: "x" })),
      ),
    ).toBe("event:ssh_owner_alias_policy_rejected");
    expect(classifySshOwnerStderrLine(bytes("Warning: Permanently added 'h' (ED25519)"))).toBe(
      "unclassified",
    );
    expect(classifySshOwnerStderrLine(bytes(JSON.stringify({ event: "Has Space" })))).toBe(
      "unclassified",
    );
  });
});
