import { createHash, randomBytes } from "node:crypto";
import { lstat, symlink } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { makeLiveTransfer, waitForLiveTransfer } from "./transfer.realAgent.fixture.ts";

describe("local transfer agent process", () => {
  it("uploads and downloads exact bytes through disposable ephemeral agent processes", async () => {
    const upload = await makeLiveTransfer("upload", "payload", true);
    const download = await makeLiveTransfer("download", "payload", true);
    const bytes = randomBytes(256 * 1024);
    const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
    try {
      await upload.write(join(upload.local, "payload"), bytes);
      await upload.manager.start(upload.spec, upload.proxy);
      const uploaded = await waitForLiveTransfer(
        upload,
        (snapshot) => snapshot?.state === "done" || snapshot?.state === "failed",
      );
      expect(uploaded.state).toBe("done");
      expect(uploaded.bytesDone).toBe(bytes.length);
      expect(uploaded.bytesTotal).toBe(bytes.length);
      expect(uploaded.filesDone).toBe(1);
      expect(uploaded.filesTotal).toBe(1);
      expect(uploaded.warnings).toEqual([]);
      expect(uploaded.published).toHaveLength(1);
      const expectedPath = join(upload.root, "received", "payload");
      expect(uploaded.published[0]?.destinationPath).toBe(expectedPath);
      const uploadedBytes = await upload.read(expectedPath);
      expect(digest(uploadedBytes)).toBe(digest(bytes));
      await upload.waitForExecution();

      await download.write(join(download.root, "payload"), uploadedBytes);
      await download.manager.start(download.spec, download.proxy);
      const downloaded = await waitForLiveTransfer(
        download,
        (snapshot) => snapshot?.state === "done" || snapshot?.state === "failed",
      );
      expect(downloaded.state).toBe("done");
      expect(downloaded.bytesDone).toBe(bytes.length);
      expect(downloaded.bytesTotal).toBe(bytes.length);
      expect(downloaded.filesDone).toBe(1);
      expect(downloaded.filesTotal).toBe(1);
      expect(downloaded.warnings).toEqual([]);
      expect(downloaded.published).toHaveLength(1);
      expect(digest(await download.read(join(download.local, "downloaded", "payload")))).toBe(
        digest(uploadedBytes),
      );
      await download.waitForExecution();
    } finally {
      await download.close();
      await upload.close();
    }
  }, 120_000);

  it("completes a tree with a skipped unsafe symlink and preserves its warning", async () => {
    const live = await makeLiveTransfer("upload", "tree", true);
    const sourceRoot = join(live.local, "tree");
    const payload = Buffer.from("kept tree payload\n");
    try {
      await live.mkdir(sourceRoot);
      await live.write(join(sourceRoot, "kept.txt"), payload);
      await live.write(join(live.local, "outside.txt"), Buffer.from("outside"));
      await symlink("../outside.txt", join(sourceRoot, "escape-link"));
      await live.manager.start(live.spec, live.proxy);
      const snapshot = await waitForLiveTransfer(
        live,
        (candidate) => candidate?.state === "doneWithWarnings" || candidate?.state === "failed",
        15_000,
      );
      expect(snapshot.state).toBe("doneWithWarnings");
      expect(snapshot.bytesDone).toBe(payload.length);
      expect(snapshot.bytesTotal).toBe(payload.length);
      expect(snapshot.filesDone).toBe(3);
      expect(snapshot.filesTotal).toBe(3);
      expect(snapshot.warnings).toEqual([
        {
          code: "UNSAFE_SYMLINK",
          entryPath: "tree/escape-link",
          message: "Skipped: the link target is outside the transferred tree or is unsafe.",
        },
      ]);
      expect(snapshot.published).toHaveLength(1);
      expect(await live.read(join(live.root, "received", "tree", "kept.txt"))).toEqual(payload);
      await expect(lstat(join(live.root, "received", "tree", "escape-link"))).rejects.toMatchObject(
        { code: "ENOENT" },
      );
      await live.waitForExecution();
    } finally {
      await live.close();
    }
  }, 60_000);
});
