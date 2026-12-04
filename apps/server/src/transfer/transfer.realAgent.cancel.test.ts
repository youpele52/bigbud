import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  makeLiveTransfer,
  targetSkipReason,
  waitForLiveTransfer,
} from "./transfer.realAgent.fixture.ts";

describe.skipIf(targetSkipReason !== undefined)("R9 M3 same-host agent cancellation", () => {
  it(
    "cancels a real-agent transfer and verifies no destination is published",
    { timeout: 600_000 },
    async () => {
      const live = await makeLiveTransfer("upload");
      try {
        await live.write(join(live.local, "payload"), randomBytes(256 * 1024 * 1024));
        await live.manager.start(live.spec, live.proxy);
        const inFlight = await waitForLiveTransfer(
          live,
          (candidate) => candidate?.state === "running" && candidate.bytesDone > 0,
          120_000,
        );
        expect(inFlight.bytesDone).toBeLessThan(256 * 1024 * 1024);
        await live.manager.cancel(live.spec.transferId, live.proxy);
        const cancelled = await waitForLiveTransfer(
          live,
          (candidate) => candidate?.state === "cancelled" || candidate?.state === "failed",
        );
        expect(cancelled.state).toBe("cancelled");
        expect(cancelled.published).toEqual([]);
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
