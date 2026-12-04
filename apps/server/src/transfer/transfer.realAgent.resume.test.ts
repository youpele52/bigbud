import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  makeLiveTransfer,
  targetSkipReason,
  waitForLiveTransfer,
} from "./transfer.realAgent.fixture.ts";

describe.skipIf(targetSkipReason !== undefined)("R9 M3 same-host agent pause and resume", () => {
  it(
    "pauses a nonzero in-flight transfer and resumes it against a real agent process",
    { timeout: 600_000 },
    async () => {
      const live = await makeLiveTransfer("upload");
      const bytes = randomBytes(128 * 1024 * 1024);
      try {
        await live.write(join(live.local, "payload"), bytes);
        await live.manager.start(live.spec, live.proxy);
        const inFlight = await waitForLiveTransfer(
          live,
          (candidate) => candidate?.state === "running" && candidate.bytesDone > 0,
          120_000,
        );
        expect(inFlight.bytesDone).toBeLessThan(bytes.length);
        expect(live.executionRuns()).toBe(1);
        await live.manager.pause(live.spec.transferId);
        const paused = await waitForLiveTransfer(
          live,
          (candidate) => candidate?.state === "paused",
        );
        expect(paused.bytesDone).toBeGreaterThan(0);
        expect(paused.bytesDone).toBeLessThan(bytes.length);
        expect(paused.published).toEqual([]);
        await live.waitForExecution(1);
        await live.manager.resume(live.spec.transferId, live.proxy);
        const completed = await waitForLiveTransfer(
          live,
          (candidate) => candidate?.state === "done" || candidate?.state === "failed",
          120_000,
        );
        expect(completed.state).toBe("done");
        expect(completed.bytesDone).toBe(bytes.length);
        expect(completed.filesDone).toBe(1);
        expect(completed.warnings).toEqual([]);
        expect(await live.read(join(live.root, "received", "payload"))).toEqual(bytes);
        await live.waitForExecution(2);
        expect(live.executionRuns()).toBe(2);
      } finally {
        await live.close();
      }
    },
  );
});
