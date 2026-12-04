import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: { add: vi.fn(() => "toast-id"), update: vi.fn(), close: vi.fn() },
  nameSshTarget: vi.fn(() => "api (devbox)"),
}));
vi.mock("../ui/toast", () => ({ toastManager: mocks.toast }));
vi.mock("../remote/SshTargetLine.target", () => ({ nameSshTargetNow: mocks.nameSshTarget }));

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import {
  announceRestartProgress,
  announceTransfer,
  resetResumingTransfers,
} from "./transferToasts";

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
  beforeEach(() => {
    resetResumingTransfers();
    vi.clearAllMocks();
  });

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

  it("shows the connection wait reason before file totals are known", () => {
    announceTransfer({
      ...snapshot,
      transferId: "67".repeat(16),
      direction: "upload",
      state: "queued",
      reason: "Waiting for a connection",
      filesDone: 0,
      filesTotal: 0,
      bytesDone: 0,
      bytesTotal: 0,
    });
    expect(mocks.toast.add).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Preparing upload",
        description: "Waiting for a connection",
      }),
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

  it("aggregates interrupted restart through queued, scanning, and running", () => {
    const interrupted = (transferId: string): TransferSnapshot => ({
      ...snapshot,
      transferId,
      state: "paused",
      reason: "interrupted",
    });
    const firstId = snapshot.transferId;
    const secondId = "1123456789abcdef0123456789abcdef";
    const previous = new Map([
      [firstId, interrupted(firstId)],
      [secondId, interrupted(secondId)],
    ]);
    const announce = (next: TransferSnapshot) => {
      const tracked = announceRestartProgress(previous.get(next.transferId), next);
      announceTransfer(next, tracked);
      previous.set(next.transferId, next);
    };

    announce({ ...snapshot, state: "queued" });
    announce({ ...snapshot, transferId: secondId, state: "queued" });
    announce({ ...snapshot, state: "scanning" });
    announce({ ...snapshot, transferId: secondId, state: "scanning" });
    announce(snapshot);
    announce({ ...snapshot, state: "paused", reason: "interrupted" });
    announce({ ...snapshot, state: "queued" });
    announce({ ...snapshot, state: "scanning" });
    announce(snapshot);
    announce({ ...snapshot, transferId: secondId });

    expect(mocks.toast.add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "loading",
        title: "Resuming 1 transfer",
        description: "1 queued",
        timeout: 0,
      }),
    );
    expect(mocks.toast.update).toHaveBeenCalledWith(
      "toast-id",
      expect.objectContaining({ type: "loading", title: "Resuming 2 transfers" }),
    );
    expect(mocks.toast.update).toHaveBeenCalledWith(
      "toast-id",
      expect.objectContaining({ type: "loading", description: "2 scanning" }),
    );
    expect(mocks.toast.update).toHaveBeenNthCalledWith(
      5,
      "toast-id",
      expect.objectContaining({
        type: "loading",
        title: "Resuming 1 transfer",
        description: "1 scanning",
      }),
    );
    expect(mocks.toast.update).toHaveBeenLastCalledWith(
      "toast-id",
      expect.objectContaining({
        type: "success",
        title: "2 transfers resumed",
        description: "Interrupted transfers are running again.",
      }),
    );
  });
});
