import { beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  listener: undefined as ((snapshot: unknown) => void) | undefined,
  subscribe: vi.fn((listener: (snapshot: unknown) => void) => {
    mocks.listener = listener;
    return vi.fn();
  }),
  list: vi.fn(async () => []),
}));

vi.mock("../../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => ({ transfers: { subscribe: mocks.subscribe, list: mocks.list } }),
}));
vi.mock("./transferToasts", () => ({
  announceResumingTransfer: vi.fn(),
  announceTransfer: vi.fn(),
  resetResumingTransfers: vi.fn(),
}));

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { __resetTransferStoreForTests, useTransferSnapshots } from "./transferStore";

function SnapshotProbe() {
  const snapshots = useTransferSnapshots();
  return <div>{snapshots.map((snapshot) => snapshot.reason).join(",")}</div>;
}

describe("browser transfer store", () => {
  beforeEach(() => {
    __resetTransferStoreForTests();
    mocks.listener = undefined;
    mocks.subscribe.mockClear();
    mocks.list.mockReset().mockResolvedValue([]);
  });

  it("subscribes to transfer progress without a desktop bridge", async () => {
    expect(window.desktopBridge).toBeUndefined();
    const mounted = await render(<SnapshotProbe />);
    expect(mocks.subscribe).toHaveBeenCalledOnce();

    mocks.listener?.({
      transferId: "0123456789abcdef0123456789abcdef",
      state: "running",
      reason: "Browser upload",
      bytesDone: 1,
      bytesTotal: 2,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    } satisfies TransferSnapshot);

    await expect.element(page.getByText("Browser upload")).toBeVisible();
    await mounted.unmount();
  });
});
