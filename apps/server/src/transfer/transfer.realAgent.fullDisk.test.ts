import { randomBytes } from "node:crypto";
import { statfs } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  makeLiveTransfer,
  targetSkipReason,
  waitForLiveTransfer,
} from "./transfer.realAgent.fixture.ts";

describe.skipIf(targetSkipReason !== undefined)("R9 M3 same-host agent full disk", () => {
  it(
    "returns a typed insufficient-space failure without publishing",
    { timeout: 600_000 },
    async () => {
      const live = await makeLiveTransfer("upload");
      try {
        const disk = await statfs(live.root);
        const capacityBytes = disk.blocks * disk.bsize;
        expect(disk.type).toBe(0x01021994);
        expect(capacityBytes).toBeGreaterThanOrEqual(60 * 1024 ** 2);
        expect(capacityBytes).toBeLessThanOrEqual(68 * 1024 ** 2);
        await live.write(join(live.local, "payload"), randomBytes(100 * 1024 * 1024));
        await live.manager.start(live.spec, live.proxy);
        const snapshot = await waitForLiveTransfer(
          live,
          (candidate) => candidate?.state === "failed" || candidate?.state === "done",
          120_000,
        );
        expect(snapshot.state).toBe("failed");
        expect(snapshot.reason).toMatch(/doesn.t have enough free space/i);
        expect(snapshot.reason).toContain("Nothing was copied.");
        expect(snapshot.published).toEqual([]);
        await expect(live.read(join(live.root, "received", "payload"))).rejects.toMatchObject({
          code: "ENOENT",
        });
        await live.waitForExecution();
      } finally {
        await live.close();
      }
    },
  );
});
