import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { makeLiveTransfer, targetConfig, targetSkipReason } from "./transfer.realAgent.fixture.ts";

describe.skipIf(targetSkipReason !== undefined)("R9 M3 live agent cancellation", () => {
  it(
    "cancels a real-agent transfer and verifies no destination is published",
    { timeout: 600_000 },
    async () => {
      const live = await makeLiveTransfer("upload");
      try {
        await live.write(join(live.local, "payload"), randomBytes(256 * 1024 * 1024));
        await live.manager.start(live.spec, live.proxy);
        await live.manager.cancel(live.spec.transferId, live.proxy);
        await expect(
          live.read(join(targetConfig!.workspaceRoot, "received", "payload")),
        ).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await live.close();
      }
    },
  );
});
