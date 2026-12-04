import "../../index.css";

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => {
  const snapshots = new Map<string, TransferSnapshot>();
  const listeners = new Map<string, (snapshot: TransferSnapshot) => void>();
  return {
    snapshots,
    listeners,
    subscribe: vi.fn((transferId: string, listener: (snapshot: TransferSnapshot) => void) => {
      listeners.set(transferId, listener);
      const current = snapshots.get(transferId);
      if (current) listener(current);
      return () => listeners.delete(transferId);
    }),
  };
});
vi.mock("../transfers/transferStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../transfers/transferStore")>()),
  subscribeTransferSnapshot: mocks.subscribe,
}));

import { useFilesPanelNativeUploadRefresh } from "./FilesPanel.nativeUploadRefresh";

const transferId = "a".repeat(32);
const targetId = "ssh:dev";
const workspaceRoot = "/srv/project";

function snapshot(state: TransferSnapshot["state"]): TransferSnapshot {
  return {
    transferId,
    state,
    direction: "upload",
    executionTargetId: targetId,
    bytesDone: 10,
    bytesTotal: 10,
    filesDone: 1,
    filesTotal: 1,
    savedByDelta: 0,
    warnings: [],
    published: [],
  };
}

function Harness({
  loadDirectory,
}: {
  readonly loadDirectory: (path: string, options: { readonly force: true }) => Promise<void>;
}) {
  const onNativeUploadStarted = useFilesPanelNativeUploadRefresh({
    executionTargetId: targetId,
    workspaceRoot,
    loadDirectory,
  });
  return (
    <>
      <button
        onClick={() =>
          onNativeUploadStarted({
            transferId,
            executionTargetId: targetId,
            workspaceRoot,
            relativePath: "docs",
          })
        }
      >
        Start upload
      </button>
      <button
        onClick={() => {
          const completed = snapshot("doneWithWarnings");
          mocks.snapshots.set(transferId, completed);
          mocks.listeners.get(transferId)?.(completed);
        }}
      >
        Complete upload
      </button>
    </>
  );
}

afterEach(() => {
  mocks.snapshots.clear();
  mocks.listeners.clear();
});

describe("native upload destination refresh", () => {
  it("refreshes only the dropped destination after durable success", async () => {
    const loadDirectory = vi.fn().mockResolvedValue(undefined);
    await render(<Harness loadDirectory={loadDirectory} />);

    await page.getByRole("button", { name: "Start upload" }).click();
    await page.getByRole("button", { name: "Complete upload" }).click();

    await vi.waitFor(() => expect(loadDirectory).toHaveBeenCalledWith("docs", { force: true }));
    expect(loadDirectory).toHaveBeenCalledTimes(1);
    expect(mocks.listeners.has(transferId)).toBe(false);
  });
});
