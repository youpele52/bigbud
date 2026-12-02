import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { makeLiveTransfer, targetConfig, targetSkipReason } from "./transfer.realAgent.fixture.ts";

describe.skipIf(targetSkipReason !== undefined)("R9 M3 live agent download", () => {
  it(
    "downloads and verifies real workspace bytes through the production transfer executor",
    { timeout: 600_000 },
    async () => {
      const live = await makeLiveTransfer("download");
      const bytes = randomBytes(2 * 1024 * 1024);
      try {
        await live.write(join(targetConfig!.workspaceRoot, "payload"), bytes);
        await live.manager.start(live.spec, live.proxy);
        await waitFor(async () =>
          expect(await live.read(join(live.local, "downloaded", "payload"))).toEqual(bytes),
        );
      } finally {
        await live.close();
      }
    },
  );
});

async function waitFor(assertion: () => void | Promise<void>) {
  const deadline = Date.now() + 60_000;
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
