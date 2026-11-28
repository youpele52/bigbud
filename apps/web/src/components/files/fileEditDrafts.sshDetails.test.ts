import { afterEach, describe, expect, it, vi } from "vitest";

import {
  changeFileEditDraft,
  fileEditKey,
  getFileEditDraft,
  observeFileEditRead,
} from "./fileEditDrafts";
import { withoutStaleSshDetails, type FileEditDraft } from "./fileEditDrafts.state";

const write = vi.hoisted(() => vi.fn());
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({ projects: { writeFile: write } }),
}));

const RAW = "ssh: connect to host devbox port 22: Connection refused";
const details = { raw: RAW };

function draft(overrides: Partial<FileEditDraft>): FileEditDraft {
  return {
    contents: "a",
    baseContents: "a",
    baseHash: "h",
    status: "error",
    savedAt: null,
    message: "Save failed.",
    diskVerified: false,
    retryAllowed: false,
    verificationEpoch: 0,
    needsVerification: true,
    remote: true,
    ...overrides,
  };
}

afterEach(() => {
  write.mockReset();
});

describe("save failure SSH details", () => {
  it("keeps details with their own message and drops ones only carried forward", () => {
    const failed = draft({ sshDetails: details });
    expect(withoutStaleSshDetails(draft({}), failed)).toBe(failed);
    // Same message: an unrelated update keeps them.
    const touched = { ...failed, needsVerification: false };
    expect(withoutStaleSshDetails(failed, touched)).toBe(touched);
    // A new message that only spread the previous draft drops them.
    const next = withoutStaleSshDetails(failed, { ...failed, status: "saved", message: null });
    expect(next).not.toHaveProperty("sshDetails");
    expect(next.status).toBe("saved");
    // A new message with its own details keeps the new ones.
    const other = { raw: "Permission denied (publickey)." };
    const replaced = { ...failed, message: "Save failed again.", sshDetails: other };
    expect(withoutStaleSshDetails(failed, replaced).sshDetails).toBe(other);
  });

  it("records the server's SSH specifics on a failed save, but not on a conflict", async () => {
    const cwd = `/workspace/${crypto.randomUUID()}`;
    const relativePath = "src/example.ts";
    const key = fileEditKey(cwd, relativePath);
    observeFileEditRead({ cwd, relativePath, contents: "old", sha256: "a".repeat(64) });
    write.mockRejectedValueOnce(
      Object.assign(new Error("The SSH connection failed."), {
        writeDisposition: "terminal",
        ssh: { reason: "failed", details },
      }),
    );
    changeFileEditDraft(key, "new");
    await vi.waitFor(() => expect(getFileEditDraft(key)?.status).toBe("error"), {
      timeout: 5000,
    });
    expect(getFileEditDraft(key)?.sshDetails).toEqual(details);

    const conflictPath = "src/conflict.ts";
    const conflictKey = fileEditKey(cwd, conflictPath);
    observeFileEditRead({
      cwd,
      relativePath: conflictPath,
      contents: "old",
      sha256: "b".repeat(64),
    });
    write.mockRejectedValueOnce(
      Object.assign(new Error("workspace file changed since it was read"), {
        writeDisposition: "terminal",
        conflict: true,
        ssh: { reason: "failed", details },
      }),
    );
    changeFileEditDraft(conflictKey, "new");
    await vi.waitFor(() => expect(getFileEditDraft(conflictKey)?.status).toBe("conflict"), {
      timeout: 5000,
    });
    expect(getFileEditDraft(conflictKey)?.sshDetails).toBeNull();
  });
});
