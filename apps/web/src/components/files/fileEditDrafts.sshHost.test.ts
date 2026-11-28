import { describe, expect, it, vi } from "vitest";

import {
  changeFileEditDraft,
  fileEditKey,
  getFileEditDraft,
  observeFileEditRead,
} from "./fileEditDrafts";

const write = vi.hoisted(() => vi.fn());
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({ projects: { writeFile: write } }),
}));

describe("SSH save errors", () => {
  it("name the host instead of the neutral server phrase", async () => {
    const executionTargetId = "ssh:host=box&user=me&transport=direct-ssh";
    const cwd = `/workspace/${crypto.randomUUID()}`;
    const key = fileEditKey(cwd, "file.txt", executionTargetId);
    observeFileEditRead({
      cwd,
      relativePath: "file.txt",
      executionTargetId,
      contents: "old",
      sha256: "a".repeat(64),
    });
    write.mockRejectedValueOnce(
      Object.assign(new Error("The save on this SSH host was refused"), {
        writeDisposition: "terminal",
      }),
    );
    changeFileEditDraft(key, "draft");
    await vi.waitFor(() => expect(getFileEditDraft(key)?.status).toBe("error"), {
      timeout: 5000,
    });
    expect(getFileEditDraft(key)?.message).toContain("The save on me@box was refused");
  });
});
