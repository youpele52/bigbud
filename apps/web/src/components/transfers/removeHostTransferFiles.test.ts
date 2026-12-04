import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  removeTransferFiles: vi.fn(),
  grant: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("../../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => ({ transfers: { removeTransferFiles: mocks.removeTransferFiles } }),
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));

import { removeHostTransferFiles } from "./removeHostTransferFiles";

const removeGrant = {
  operation: "removeHostFiles" as const,
  direction: "none" as const,
  canonicalLocalPath: "/home/user/.bigbud/transfers",
  targetId: "remote-a",
  expiryUnixMs: 1_800_000_000_000,
  nonce128: "0123456789abcdef0123456789abcdef",
  mac: "a".repeat(64),
};

describe("remove bigbud transfer files", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.grant.mockResolvedValue(removeGrant);
    mocks.removeTransferFiles.mockResolvedValue(undefined);
    vi.stubGlobal("window", {
      desktopBridge: { transferGrantRemoveHostFiles: mocks.grant },
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("requires a main-process grant before requesting server cleanup", async () => {
    await removeHostTransferFiles("remote-a");
    expect(mocks.grant).toHaveBeenCalledExactlyOnceWith("remote-a");
    expect(mocks.removeTransferFiles).toHaveBeenCalledExactlyOnceWith({
      targetId: "remote-a",
      grant: removeGrant,
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Removed bigbud transfer files" }),
    );
  });

  it("does not call the server when the native confirmation is declined", async () => {
    mocks.grant.mockResolvedValueOnce(null);
    await removeHostTransferFiles("remote-a");
    expect(mocks.removeTransferFiles).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("surfaces a server refusal while a transfer is active", async () => {
    mocks.removeTransferFiles.mockRejectedValueOnce(
      new Error("An active transfer is using this target."),
    );
    await removeHostTransferFiles("remote-a");
    expect(mocks.removeTransferFiles).toHaveBeenCalledExactlyOnceWith({
      targetId: "remote-a",
      grant: removeGrant,
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title: "Unable to remove bigbud transfer files",
        description: "An active transfer is using this target.",
      }),
    );
  });
});
