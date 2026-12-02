import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  startTransfer: vi.fn(async () => "0123456789abcdef0123456789abcdef"),
  getPublishedGrant: vi.fn(),
  registerPublished: vi.fn(async () => "opaque-drag-id"),
  startDrag: vi.fn(() => true),
}));

vi.mock("../../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => ({
    transfers: {
      start: mocks.startTransfer,
      getPublishedGrant: mocks.getPublishedGrant,
    },
  }),
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));

import {
  downloadRemoteEntry,
  registerPublishedTransferDrag,
  startPublishedTransferDrag,
} from "./fileTransferActions";

describe("published transfer drag authorization", () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.startTransfer.mockResolvedValue("0123456789abcdef0123456789abcdef");
    mocks.getPublishedGrant.mockResolvedValue({
      transferId: "0123456789abcdef0123456789abcdef",
      canonicalLocalPath: "/Users/test/Downloads/report.pdf",
      destinationRoot: "/Users/test/Downloads",
      expiryUnixMs: 1_800_000_000_000,
      nonce128: "0123456789abcdef0123456789abcdef",
      mac: "a".repeat(64),
    });
    vi.stubGlobal("window", {
      desktopBridge: {
        transferGrantDownloadsPath: vi.fn(async () => ({
          path: "/Users/test/Downloads",
          grantId: "destination-grant-id",
          grant: {
            operation: "download",
            direction: "download",
            canonicalLocalPath: "/Users/test/Downloads",
            targetId: "remote-a",
            expiryUnixMs: 1_800_000_000_000,
            nonce128: "0123456789abcdef0123456789abcdef",
            mac: "b".repeat(64),
          },
        })),
        transferRegisterPublishedFile: mocks.registerPublished,
        transferStartDrag: mocks.startDrag,
      },
    });
  });

  it("registers the signed server assertion and starts drag by opaque ID only", async () => {
    await downloadRemoteEntry({
      executionTargetId: "remote-a",
      workspaceRoot: "/workspace/project",
      relativePath: "report.pdf",
      kind: "file",
      saveAs: false,
    });
    const transferId = "0123456789abcdef0123456789abcdef";
    const destinationPath = "/Users/test/Downloads/report.pdf";
    await expect(registerPublishedTransferDrag(transferId, destinationPath)).resolves.toBe(
      "opaque-drag-id",
    );

    expect(mocks.getPublishedGrant).toHaveBeenCalledExactlyOnceWith({
      transferId,
      destinationPath,
    });
    expect(mocks.registerPublished).toHaveBeenCalledExactlyOnceWith(
      "destination-grant-id",
      expect.objectContaining({ canonicalLocalPath: destinationPath }),
    );
    expect(startPublishedTransferDrag(transferId, destinationPath, "opaque-drag-id")).toBe(true);
    expect(mocks.startDrag).toHaveBeenCalledExactlyOnceWith("opaque-drag-id");
    expect(mocks.startDrag).not.toHaveBeenCalledWith("destination-grant-id", destinationPath);
    await expect(registerPublishedTransferDrag(transferId, destinationPath)).resolves.toBe(
      "opaque-drag-id",
    );
    expect(mocks.getPublishedGrant).toHaveBeenCalledTimes(2);
    expect(mocks.registerPublished).toHaveBeenCalledTimes(2);
  });
});
