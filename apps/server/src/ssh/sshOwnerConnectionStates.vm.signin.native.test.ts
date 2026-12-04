import { readFile } from "node:fs/promises";
import path from "node:path";

import { expect, it } from "vitest";

import { record } from "./sshOwnerConnectionStates.live.fixture.ts";
import {
  recordStates,
  sleep,
  vm,
  vmConfig,
  vmEnabled,
  withVmOwner,
  type VmMode,
} from "./sshOwnerConnectionStates.vm.fixture.ts";
import { failureCode, tally, vmOps } from "./sshOwnerConnectionStates.vm.ops.ts";
import type { InAppCredential } from "./sshOwnerProductionCredential.ts";
import { unlockProductionSshCredential } from "./sshOwnerProductionPicker.ts";

/**
 * Phase 7 on a Linux VM: in-app sign-in (password, key passphrase) with many requests waiting.
 * One prompt per connect, everything else waits and runs after the sign-in; a host drop after
 * sign-in asks once more (the master is gone) and nothing is refused for timing.
 */
const secretFile = (mode: VmMode) =>
  path.join(vmConfig!.keyDir, mode === "password" ? "password" : "passphrase");

async function unlock(id: string, credential: InAppCredential, secret: string) {
  return unlockProductionSshCredential({
    executionTargetId: id,
    credential,
    secret: Buffer.from(secret, "utf8"),
  }).then(
    () => "ok",
    (error: unknown) => failureCode(error),
  );
}

/** Starts `count` mixed requests; returns them and the first prompt seen. */
function waiting(ops: ReturnType<typeof vmOps>, count: number) {
  return Array.from({ length: count }, (_, index) =>
    index % 3 === 0 ? ops.folders() : index % 3 === 1 ? ops.gitStatus() : ops.readFile("f2.txt"),
  );
}

for (const [mode, credential] of [
  ["password", "password"],
  ["passphrase", "keyPassphrase"],
] as const) {
  it.skipIf(!vmEnabled)(
    `S6-${mode}: one prompt for 12 waiting requests, all run after sign-in; a drop asks once more`,
    { timeout: 240_000 },
    async () => {
      const secret = (await readFile(secretFile(mode), "utf8")).trim();
      await withVmOwner(async () => {
        const label = `S6-${mode}`;
        const states = recordStates(label);
        const ops = vmOps(mode);
        const before = vm("log", mode);
        const first = waiting(ops, 12);
        // The UI shows the prompt from the first refusal; the rest stay buffered meanwhile.
        await sleep(1_500);
        const wrong = await unlock(ops.id, credential, `${secret}-wrong`);
        await sleep(500);
        const right = await unlock(ops.id, credential, secret);
        const firstResults = await Promise.all(first);
        const signedIn = vm("log", mode);
        // The host drops; the master and its sign-in are gone.
        vm("stop", mode);
        await sleep(1_000);
        vm("start", mode);
        await sleep(500);
        const second = waiting(ops, 6);
        await sleep(1_500);
        const again = await unlock(ops.id, credential, secret);
        const secondResults = await Promise.all(second);
        await record({
          kind: label,
          first: tally(firstResults),
          wrong,
          right,
          second: tally(secondResults),
          again,
          sshdBefore: before,
          sshdSignedIn: signedIn,
          sshdAfter: vm("log", mode),
          phases: states.phases(mode),
        });
        states.stop();
        const prompt = credential === "password" ? "prompt:password" : "prompt:ssh-key-passphrase";
        expect(right).toBe("ok");
        expect(firstResults.filter((result) => result === prompt).length).toBe(1);
        expect(firstResults.filter((result) => result === "ok").length).toBe(11);
        expect(again).toBe("ok");
        // One prompt per connect: the reconnect's sign-in is carried by one caller at most.
        expect(secondResults.filter((result) => result === prompt).length).toBeLessThanOrEqual(1);
        expect(secondResults.filter((result) => result !== "ok" && result !== prompt)).toEqual([]);
        expect(states.phases(mode).at(-1)).toBe("connected");
      });
    },
  );
}
