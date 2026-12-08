import { beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  listener: undefined as ((snapshot: unknown) => void) | undefined,
  options: undefined as { onResubscribe?: () => void } | undefined,
  subscribe: vi.fn(
    (listener: (snapshot: unknown) => void, options?: { onResubscribe?: () => void }) => {
      mocks.listener = listener;
      mocks.options = options;
      return vi.fn();
    },
  ),
  list: vi.fn(
    async (): Promise<
      ReadonlyArray<import("@bigbud/contracts/transfer/transfer.schema.ts").TransferSnapshot>
    > => [],
  ),
  clearHistory: vi.fn(async (): Promise<ReadonlyArray<string>> => []),
  announceRestartProgress: vi.fn(() => false),
  announceTransfer: vi.fn(),
}));

vi.mock("../../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => ({
    transfers: {
      subscribe: mocks.subscribe,
      list: mocks.list,
      clearHistory: mocks.clearHistory,
    },
  }),
}));
vi.mock("./transferToasts", () => ({
  announceRestartProgress: mocks.announceRestartProgress,
  announceTransfer: mocks.announceTransfer,
}));

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import {
  __resetTransferStoreForTests,
  clearTransferHistory,
  getTransferSnapshots,
  upsertTransferSnapshot,
  useTransferSnapshots,
} from "./transferStore";

function SnapshotProbe() {
  const snapshots = useTransferSnapshots();
  return <div>{snapshots.map((snapshot) => snapshot.reason).join(",")}</div>;
}

describe("browser transfer store", () => {
  beforeEach(() => {
    __resetTransferStoreForTests();
    mocks.listener = undefined;
    mocks.options = undefined;
    mocks.subscribe.mockClear();
    mocks.announceRestartProgress.mockReset().mockReturnValue(false);
    mocks.announceTransfer.mockReset();
    mocks.list.mockReset().mockResolvedValue([]);
    mocks.clearHistory.mockReset().mockResolvedValue([]);
  });

  it("suppresses startup snapshots but announces later transfer progress", async () => {
    const initial = {
      transferId: "1123456789abcdef0123456789abcdef",
      state: "running",
      bytesDone: 1,
      bytesTotal: 10,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    } satisfies TransferSnapshot;
    mocks.list.mockResolvedValue([initial]);
    const mounted = await render(<SnapshotProbe />);
    mocks.listener?.(initial);
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.announceTransfer).not.toHaveBeenCalled();

    const advanced = { ...initial, bytesDone: 2 };
    mocks.listener?.(advanced);
    expect(mocks.announceTransfer).toHaveBeenCalledExactlyOnceWith(advanced, false);
    await mounted.unmount();
  });

  it("ignores out-of-order list responses from overlapping refreshes", async () => {
    const pending: Array<(items: ReadonlyArray<TransferSnapshot>) => void> = [];
    mocks.list.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    const mounted = await render(<SnapshotProbe />);
    mocks.options?.onResubscribe?.();
    const current = {
      transferId: "6123456789abcdef0123456789abcdef",
      state: "running",
      bytesDone: 2,
      bytesTotal: 10,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    } satisfies TransferSnapshot;
    const obsolete = { ...current, bytesDone: 1 };
    pending[1]?.([current]);
    await Promise.resolve();
    await Promise.resolve();
    pending[0]?.([obsolete]);
    await Promise.resolve();
    await Promise.resolve();
    expect(getTransferSnapshots()).toEqual([current]);
    await mounted.unmount();
  });

  it("does not establish an empty baseline when listing fails", async () => {
    mocks.list.mockRejectedValueOnce(new Error("offline"));
    const mounted = await render(<SnapshotProbe />);
    await Promise.resolve();
    await Promise.resolve();
    const first = {
      transferId: "7123456789abcdef0123456789abcdef",
      state: "running",
      bytesDone: 1,
      bytesTotal: 10,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    } satisfies TransferSnapshot;
    mocks.listener?.(first);
    mocks.listener?.({ ...first, bytesDone: 2 });
    expect(mocks.announceTransfer).not.toHaveBeenCalled();
    await mounted.unmount();
  });

  it("preserves and announces a local transfer started before the list baseline", async () => {
    let resolveList: ((items: ReadonlyArray<TransferSnapshot>) => void) | undefined;
    mocks.list.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const started = {
      transferId: "5123456789abcdef0123456789abcdef",
      state: "running",
      bytesDone: 0,
      bytesTotal: 10,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    } satisfies TransferSnapshot;
    const mounted = await render(<SnapshotProbe />);
    upsertTransferSnapshot(started);
    resolveList?.([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(getTransferSnapshots()).toEqual([started]);
    expect(mocks.announceTransfer).toHaveBeenCalledExactlyOnceWith(started);
    await mounted.unmount();
  });

  it("preserves every stream update until the pending list reconciles", async () => {
    let resolveList: ((items: ReadonlyArray<TransferSnapshot>) => void) | undefined;
    mocks.list.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const mounted = await render(<SnapshotProbe />);
    const latest = Array.from(
      { length: 513 },
      (_, index) =>
        ({
          transferId: index.toString(16).padStart(32, "0"),
          state: "running" as const,
          bytesDone: 2,
          bytesTotal: 10,
          filesDone: 0,
          filesTotal: 1,
          savedByDelta: 0,
          warnings: [],
          published: [],
        }) satisfies TransferSnapshot,
    );
    const emit = mocks.listener;
    for (const snapshot of latest) emit?.(snapshot);
    resolveList?.(latest.map((snapshot) => ({ ...snapshot, bytesDone: 1 })));
    await Promise.resolve();
    await Promise.resolve();
    expect(getTransferSnapshots()).toHaveLength(513);
    expect(getTransferSnapshots()[0]).toEqual(latest[0]);
    await mounted.unmount();
  });

  it("keeps interrupted recovery notices on reconnect", async () => {
    const interrupted = {
      transferId: "2123456789abcdef0123456789abcdef",
      state: "paused",
      reason: "interrupted",
      bytesDone: 1,
      bytesTotal: 10,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    } satisfies TransferSnapshot;
    mocks.list.mockResolvedValue([interrupted]);
    const mounted = await render(<SnapshotProbe />);
    await Promise.resolve();
    await Promise.resolve();
    mocks.announceRestartProgress.mockReturnValue(true);
    const resumed = {
      ...interrupted,
      state: "queued" as const,
      reason: undefined,
    } satisfies TransferSnapshot;
    mocks.list.mockResolvedValueOnce([resumed]);
    mocks.options?.onResubscribe?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.announceTransfer).toHaveBeenCalledWith(resumed, true);
    await mounted.unmount();
  });

  it("removes cleared transfers immediately and ignores stale replay", async () => {
    const cleared = {
      transferId: "3123456789abcdef0123456789abcdef",
      state: "running",
      bytesDone: 1,
      bytesTotal: 10,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    } satisfies TransferSnapshot;
    const mounted = await render(<SnapshotProbe />);
    await Promise.resolve();
    await Promise.resolve();
    mocks.listener?.(cleared);
    expect(getTransferSnapshots()).toEqual([cleared]);

    mocks.clearHistory.mockResolvedValueOnce([cleared.transferId]);
    await clearTransferHistory();
    expect(getTransferSnapshots()).toEqual([]);

    mocks.listener?.(cleared);
    mocks.list.mockResolvedValueOnce([cleared]);
    mocks.options?.onResubscribe?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(getTransferSnapshots()).toEqual([]);
    expect(mocks.announceTransfer).toHaveBeenCalledExactlyOnceWith(cleared, false);
    await mounted.unmount();
  });

  it("hides remote history tombstones before announcing or reloading snapshots", async () => {
    const hidden = {
      transferId: "4123456789abcdef0123456789abcdef",
      state: "done",
      historyHidden: true,
      bytesDone: 10,
      bytesTotal: 10,
      filesDone: 1,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    } satisfies TransferSnapshot;
    mocks.list.mockResolvedValue([hidden]);
    const mounted = await render(<SnapshotProbe />);
    await Promise.resolve();
    await Promise.resolve();
    expect(getTransferSnapshots()).toEqual([]);
    expect(mocks.announceTransfer).not.toHaveBeenCalled();

    mocks.listener?.(hidden);
    mocks.list.mockResolvedValueOnce([{ ...hidden, historyHidden: false }]);
    mocks.options?.onResubscribe?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(getTransferSnapshots()).toEqual([]);
    expect(mocks.announceTransfer).not.toHaveBeenCalled();
    await mounted.unmount();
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
