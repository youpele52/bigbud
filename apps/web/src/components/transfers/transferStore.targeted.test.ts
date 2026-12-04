import { afterEach, expect, it, vi } from "vitest";

vi.mock("./transferToasts", () => ({
  announceRestartProgress: () => false,
  announceTransfer: () => undefined,
}));

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import {
  __resetTransferStoreForTests,
  subscribeTransferSnapshot,
  upsertTransferSnapshot,
} from "./transferStore";

const snapshot = (transferId: string): TransferSnapshot => ({
  transferId,
  state: "running",
  direction: "upload",
  executionTargetId: "ssh:dev",
  bytesDone: 0,
  bytesTotal: 10,
  filesDone: 0,
  filesTotal: 1,
  savedByDelta: 0,
  warnings: [],
  published: [],
});

afterEach(() => __resetTransferStoreForTests());

it("notifies only the selected transfer and stops notifying after unsubscribe", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeTransferSnapshot("a".repeat(32), listener);

  upsertTransferSnapshot(snapshot("b".repeat(32)));
  expect(listener).not.toHaveBeenCalled();

  const selected = snapshot("a".repeat(32));
  upsertTransferSnapshot(selected);
  expect(listener).toHaveBeenCalledOnce();
  expect(listener).toHaveBeenCalledWith(selected);

  unsubscribe();
  upsertTransferSnapshot(snapshot("a".repeat(32)));
  expect(listener).toHaveBeenCalledOnce();
});
