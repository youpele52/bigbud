import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: { add: vi.fn(() => "toast-id"), update: vi.fn(), close: vi.fn() },
  nameSshTarget: vi.fn(() => "api (devbox)"),
}));
vi.mock("../ui/toast", () => ({ toastManager: mocks.toast }));
vi.mock("../remote/SshTargetLine.target", () => ({ nameSshTargetNow: mocks.nameSshTarget }));

import { announceResumingTransfer, announceTransfer } from "./transferToasts";

const snapshot = {
  transferId: "0123456789abcdef0123456789abcdef",
  state: "running" as const,
  bytesDone: 10,
  bytesTotal: 100,
  filesDone: 1,
  filesTotal: 2,
  savedByDelta: 0,
  warnings: [],
  published: [],
};

describe("transfer toasts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses blue progress, green success, amber warnings and red failures", () => {
    announceTransfer(snapshot);
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "loading", title: "Transfer in progress" }),
    );
    announceTransfer({ ...snapshot, state: "done" });
    const callsAfterSuccess = mocks.toast.add.mock.calls.length;
    announceTransfer({ ...snapshot, state: "done" });
    expect(mocks.toast.add).toHaveBeenCalledTimes(callsAfterSuccess);
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Transfer complete" }),
    );
    announceTransfer({
      ...snapshot,
      transferId: "1123456789abcdef0123456789abcdef",
      state: "doneWithWarnings",
      warnings: [{ code: "SYMLINK_SKIPPED", message: "A symlink was skipped." }],
    });
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "warning", title: "Transfer complete with warnings" }),
    );
    announceTransfer({
      ...snapshot,
      transferId: "2123456789abcdef0123456789abcdef",
      state: "failed",
      reason: "disk full",
    });
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Transfer failed" }),
    );
  });

  it("uses workspace display names and direction-specific upload/download copy", () => {
    const upload = {
      ...snapshot,
      transferId: "3123456789abcdef0123456789abcdef",
      direction: "upload" as const,
      executionTargetId: "ssh:target-a",
    };
    announceTransfer(upload);
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "loading",
        title: "Uploading 2 items to api (devbox)…",
      }),
    );
    announceTransfer({ ...upload, state: "done", filesDone: 2 });
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Uploaded 2 items to api (devbox)" }),
    );

    const download = {
      ...snapshot,
      transferId: "4123456789abcdef0123456789abcdef",
      direction: "download" as const,
      executionTargetId: "ssh:target-a",
    };
    announceTransfer(download);
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "loading",
        title: "Downloading 2 items from api (devbox)…",
      }),
    );
    announceTransfer({ ...download, state: "done", filesDone: 2 });
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Downloaded 2 items from api (devbox)" }),
    );
  });

  it("announces automatic resume in blue", () => {
    announceResumingTransfer(snapshot.transferId);
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({ type: "loading", title: "Resuming 1 transfers" }),
    );
  });
});
