import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  makeLiveTransfer,
  targetSkipReason,
  waitForLiveTransfer,
} from "./transfer.realAgent.fixture.ts";

describe.skipIf(targetSkipReason !== undefined)(
  "R9 M3 same-host real-agent-process download",
  () => {
    it(
      "downloads and verifies real workspace bytes through the production transfer executor",
      { timeout: 600_000 },
      async () => {
        const live = await makeLiveTransfer("download");
        const bytes = randomBytes(2 * 1024 * 1024);
        try {
          await live.write(join(live.root, "payload"), bytes);
          await live.manager.start(live.spec, live.proxy);
          const snapshot = await waitForLiveTransfer(
            live,
            (candidate) => candidate?.state === "done" || candidate?.state === "failed",
          );
          expect(snapshot.state).toBe("done");
          expect(snapshot.bytesDone).toBe(bytes.length);
          expect(snapshot.filesDone).toBe(1);
          expect(snapshot.published).toHaveLength(1);
          expect(await live.read(join(live.local, "downloaded", "payload"))).toEqual(bytes);
          await live.waitForExecution();
        } finally {
          await live.close();
        }
      },
    );
  },
);
