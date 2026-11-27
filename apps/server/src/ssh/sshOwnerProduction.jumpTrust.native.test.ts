import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { expect, it } from "vitest";

import {
  type AliasHop,
  type ExternalV2Target,
  readExternalV2Target,
  withProductionV2Owner,
} from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";

// U27 live per-hop trust over the route of sshOwnerProduction.jumpRoute.native.test.ts.
// First use starts from an empty pin file: each leg is inspected in route order, the
// later legs through the already pinned prefix. BIGBUD_TEST_U27_CHANGED_PINS names a pin
// file whose second leg (inner) holds a different key.
const target = readExternalV2Target(process.env.BIGBUD_TEST_U27_TARGET);
const hops = process.env.BIGBUD_TEST_U27_HOPS
  ? (JSON.parse(process.env.BIGBUD_TEST_U27_HOPS) as ReadonlyArray<AliasHop>)
  : undefined;
const changedPins = process.env.BIGBUD_TEST_U27_CHANGED_PINS;

const withPins = async <A>(
  pins: string | undefined,
  run: (live: Parameters<Parameters<typeof withProductionV2Owner<A>>[2]>[0]) => Promise<A>,
) => {
  const dir = mkdtempSync(path.join(homedir(), ".bb-u27-pins-"));
  try {
    const knownHostsFile = path.join(dir, "known_hosts");
    if (pins === undefined) writeFileSync(knownHostsFile, "", { mode: 0o600 });
    else copyFileSync(pins, knownHostsFile);
    const external: ExternalV2Target = { ...target!, knownHostsFile };
    return await withProductionV2Owner(external, 1, run, {
      aliasFirstTarget: true,
      aliasHops: hops!,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

it.skipIf(target === undefined || hops === undefined)(
  "asks first use for each leg in route order, then lists over the route",
  async () => {
    const seen = await withPins(undefined, async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const bound = handle.target(descriptor, { signal: undefined });
      const list = () =>
        bound.listRemoteFolders({ executionTargetId: descriptor.targetId, path: cwd } as never);
      await expect(list()).rejects.toMatchObject({ code: "trustRequired" });
      // The destination is not reachable while the first hop is unpinned.
      await expect(bound.inspectTrust(3)).rejects.toMatchObject({
        code: "trustRequired",
        jumpFailure: { leg: 1 },
      });
      const legs: unknown[] = [];
      for (let step = 0; step < 3; step += 1) {
        const trust = await bound.inspectTrust();
        if (trust.state !== "approvalRequired") throw new Error("expected a challenge");
        legs.push([trust.jumpLeg, trust.jumpLegs, trust.jumpHost]);
        await bound.approveTrust(trust.challenge, trust.jumpLeg);
      }
      const verified = await bound.inspectTrust();
      expect(verified).toMatchObject({ state: "verified", jumpLeg: 3, jumpLegs: 3 });
      expect((await list()).folders).toBeDefined();
      return legs;
    });
    const host = target!.host;
    expect(seen).toEqual([
      [1, 3, `[${host}]:${hops![0]!.port}`],
      [2, 3, `[${host}]:${hops![1]!.port}`],
      [3, 3, `[${host}]:${target!.port}`],
    ]);
  },
  240_000,
);

it.skipIf(target === undefined || hops === undefined || changedPins === undefined)(
  "reports a changed hop key with its leg and keeps the route closed",
  async () => {
    await withPins(changedPins, async ({ handle, targets }) => {
      const { descriptor, cwd } = targets[0]!;
      const bound = handle.target(descriptor, { signal: undefined });
      await expect(bound.inspectTrust()).rejects.toMatchObject({
        code: "hostKeyChanged",
        jumpFailure: { leg: 2 },
      });
      await expect(
        bound.listRemoteFolders({ executionTargetId: descriptor.targetId, path: cwd } as never),
      ).rejects.toBeDefined();
    });
  },
  240_000,
);
