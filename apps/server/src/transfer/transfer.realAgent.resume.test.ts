import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { makeLiveTransfer, targetConfig, targetSkipReason } from "./transfer.realAgent.fixture.ts";

describe.skipIf(targetSkipReason !== undefined)("R9 M3 live agent resume", () => {
  it(
    "restarts an interrupted transfer through the manager and resumes against a real agent",
    { timeout: 600_000 },
    async () => {
      const live = await makeLiveTransfer("upload");
      const bytes = randomBytes(32 * 1024 * 1024);
      try {
        await live.write(join(live.local, "payload"), bytes);
        await live.manager.start(live.spec, live.proxy);
        await live.manager.pause(live.spec.transferId);
        await live.manager.resume(live.spec.transferId, live.proxy);
        await waitFor(async () =>
          expect(await live.read(join(targetConfig!.workspaceRoot, "received", "payload"))).toEqual(
            bytes,
          ),
        );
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
