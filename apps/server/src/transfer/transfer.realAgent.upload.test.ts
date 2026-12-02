import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { makeLiveTransfer, targetSkipReason } from "./transfer.realAgent.fixture.ts";

describe.skipIf(targetSkipReason !== undefined)("R9 M3 live agent upload", () => {
  it(
    "uploads real bytes through manager scheduling, relay, and agent commit",
    { timeout: 600_000 },
    async () => {
      const live = await makeLiveTransfer("upload");
      const bytes = randomBytes(2 * 1024 * 1024);
      try {
        await live.write(join(live.local, "payload"), bytes);
        await live.manager.start(live.spec, live.proxy);
        await viWaitFor(() => expect(live.execution()).toBeDefined());
        await viWaitFor(async () =>
          expect(await live.read(join(live.root, "received", "payload"))).toEqual(bytes),
        );
      } finally {
        await live.close();
      }
    },
  );
});

async function viWaitFor(assertion: () => void | Promise<void>) {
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
