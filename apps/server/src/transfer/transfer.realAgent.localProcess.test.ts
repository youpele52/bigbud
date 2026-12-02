import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { makeLiveTransfer } from "./transfer.realAgent.fixture.ts";

describe("local transfer agent process", () => {
  it("round-trips exact bytes through ephemeral agent lanes", async () => {
    const upload = await makeLiveTransfer("upload", "payload", true);
    const download = await makeLiveTransfer("download", "received/payload", true, upload.root);
    const bytes = randomBytes(256 * 1024);
    const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
    try {
      await upload.mkdir(join(upload.root, "received"));
      await upload.write(join(upload.local, "payload"), bytes);
      await upload.manager.start(upload.spec, upload.proxy);
      await expectEventually(async () => {
        const snapshot = await upload.snapshot();
        if (snapshot?.state === "failed")
          throw new Error(`Transfer retry reason: failed ${snapshot.reason ?? ""}`);
        if (snapshot?.reason) throw new Error(`Transfer retry reason: ${snapshot.reason}`);
        expect(snapshot?.state).toBe("done");
      });
      expect(digest(await upload.read(join(upload.root, "received", "payload")))).toBe(
        digest(bytes),
      );
      await upload.waitForExecution();

      await download.mkdir(join(download.local, "downloaded"));
      await download.manager.start(download.spec, download.proxy);
      await expectEventually(async () => {
        const snapshot = await download.snapshot();
        if (snapshot?.state === "failed")
          throw new Error(`Transfer retry reason: failed ${snapshot.reason ?? ""}`);
        if (snapshot?.reason) throw new Error(`Transfer retry reason: ${snapshot.reason}`);
        expect(digest(await download.read(join(download.local, "downloaded", "payload")))).toBe(
          digest(bytes),
        );
      });
      await download.waitForExecution();
      expect((await download.snapshot())?.state).toBe("done");
    } finally {
      await download.close();
      await upload.close();
    }
  }, 120_000);
});

async function expectEventually(assertion: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await assertion();
      return;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Transfer retry reason:")) throw error;
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw lastError;
}
