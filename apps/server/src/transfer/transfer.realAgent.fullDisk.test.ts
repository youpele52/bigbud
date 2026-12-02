import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { makeLiveTransfer, targetConfig, targetSkipReason } from "./transfer.realAgent.fixture.ts";

describe.skipIf(targetSkipReason !== undefined)("R9 M3 live agent full disk", () => {
  it(
    "returns a typed insufficient-space failure without publishing",
    { timeout: 600_000 },
    async () => {
      if (targetConfig!.profile !== "debian13" && targetConfig!.profile !== "alpine") return;
      const live = await makeLiveTransfer("upload");
      try {
        // Provision workspaceRoot on a dedicated 64 MiB tmpfs before enabling this case.
        await live.write(join(live.local, "payload"), randomBytes(100 * 1024 * 1024));
        await live.manager.start(live.spec, live.proxy);
        await waitFor(async () => {
          const snapshot = await live.snapshot();
          expect(snapshot?.state).toBe("failed");
          expect(snapshot?.reason).toMatch(/SPACE|DISK|ENOSPC/i);
          expect(snapshot?.published).toEqual([]);
        });
      } finally {
        await live.close();
      }
    },
  );
});

async function waitFor(assertion: () => void | Promise<void>) {
  const deadline = Date.now() + 120_000;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      await assertion();
      return;
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw last;
}
