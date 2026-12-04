import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  snapshots: [] as Array<Record<string, unknown>>,
  controlTransfer: vi.fn(),
  dragId: null as string | null,
  startDrag: vi.fn((_dragId: string) => true),
  registerDrag: vi.fn(async () => "opaque-drag-id"),
  removeHostFiles: vi.fn(),
}));

vi.mock("./removeHostTransferFiles", () => ({
  removeHostTransferFiles: mocks.removeHostFiles,
}));
vi.mock("./transferStore", () => ({
  useTransferSnapshots: () => mocks.snapshots,
  controlTransfer: mocks.controlTransfer,
}));
vi.mock("./fileTransferActions", () => ({
  canRegisterPublishedTransferDrag: () => Boolean(mocks.dragId),
  getTransferDownloadGrantId: () => (mocks.dragId ? "destination-grant" : undefined),
  registerPublishedTransferDrag: mocks.registerDrag,
  startPublishedTransferDrag: (_transferId: string, _path: string, dragId: string) =>
    mocks.startDrag(dragId),
  usePublishedTransferDragId: () => mocks.dragId,
}));

import { TransferPanel } from "./TransferPanel";

describe("TransferPanel", () => {
  it("shows progress and controls for a running transfer", async () => {
    mocks.snapshots = [
      {
        transferId: "0123456789abcdef0123456789abcdef",
        state: "running",
        executionTargetId: "remote-a",
        bytesDone: 50,
        bytesTotal: 100,
        filesDone: 1,
        filesTotal: 2,
        savedByDelta: 20,
        warnings: [],
        published: [],
        activeFiles: [
          {
            index: 0,
            relativePath: "docs/report.pdf",
            bytesDone: 25,
            bytesTotal: 100,
            savedByDelta: 0,
            state: "transferring",
          },
        ],
        rateBytesPerSecond: 1024,
        etaSeconds: 5,
      },
    ];
    await render(<TransferPanel onClose={vi.fn()} />);
    await expect.element(page.getByRole("region", { name: "Transfers" })).toBeVisible();
    await expect.element(page.getByText("1/2 files")).toBeVisible();
    await expect.element(page.getByText(/50%/)).toBeVisible();
    await expect.element(page.getByText("report.pdf")).toBeVisible();
    await expect.element(page.getByText("25 B / 100 B")).toBeVisible();
    expect(document.body.textContent).not.toContain("/workspace/project");
    await expect.element(page.getByRole("button", { name: "Pause transfer" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Cancel transfer" })).toBeVisible();
    const cleanup = page.getByRole("button", {
      name: "Remove bigbud transfer files on remote-a",
    });
    await expect.element(cleanup).toBeVisible();
    await expect
      .element(page.getByText("Only transfer staging files are removed; published files are kept."))
      .toBeVisible();
    await userEvent.click(cleanup);
    expect(mocks.removeHostFiles).toHaveBeenCalledExactlyOnceWith("remote-a");
  });

  it("lists skipped entries with the relative path and reason", async () => {
    mocks.snapshots = [
      {
        transferId: "0123456789abcdef0123456789abcdef",
        state: "doneWithWarnings",
        bytesDone: 10,
        bytesTotal: 10,
        filesDone: 2,
        filesTotal: 2,
        savedByDelta: 0,
        warnings: [
          {
            code: "UNSAFE_SYMLINK",
            entryPath: "docs/link",
            message: "Skipped: unsafe link target.",
          },
        ],
        published: [],
      },
    ];
    await render(<TransferPanel onClose={vi.fn()} />);
    await userEvent.click(page.getByText("Transfer warnings"));
    await expect.element(page.getByText("docs/link:")).toBeVisible();
    await expect.element(page.getByText("Skipped: unsafe link target.")).toBeVisible();
  });

  it("resumes paused transfers and keeps drag-out disabled without signed authorization", async () => {
    mocks.dragId = null;
    const transferId = "0123456789abcdef0123456789abcdef";
    mocks.snapshots = [
      {
        transferId,
        state: "paused",
        bytesDone: 50,
        bytesTotal: 100,
        filesDone: 1,
        filesTotal: 2,
        savedByDelta: 0,
        warnings: [],
        published: [],
      },
    ];
    await render(<TransferPanel onClose={vi.fn()} />);
    await userEvent.click(page.getByRole("button", { name: "Resume transfer" }));
    expect(mocks.controlTransfer).toHaveBeenCalledWith("resume", transferId);

    mocks.snapshots = [
      {
        transferId,
        state: "done",
        bytesDone: 100,
        bytesTotal: 100,
        filesDone: 1,
        filesTotal: 1,
        savedByDelta: 0,
        warnings: [],
        published: [
          { sourcePath: "src.txt", destinationPath: "/Downloads/src.txt", renamed: false },
        ],
      },
    ];
    await render(<TransferPanel onClose={vi.fn()} />);
    const drag = page.getByRole("button", { name: "Drag /Downloads/src.txt to Finder" });
    await expect.element(drag).toBeDisabled();
    expect(drag.element().getAttribute("draggable")).toBe("false");
  });

  it("starts native drag with only the opaque registered drag ID", async () => {
    const transferId = "3123456789abcdef0123456789abcdef";
    mocks.dragId = "opaque-drag-id";
    mocks.startDrag.mockClear();
    mocks.snapshots = [
      {
        transferId,
        state: "done",
        bytesDone: 100,
        bytesTotal: 100,
        filesDone: 1,
        filesTotal: 1,
        savedByDelta: 0,
        warnings: [],
        published: [
          { sourcePath: "src.txt", destinationPath: "/Downloads/src.txt", renamed: false },
        ],
      },
    ];
    await render(<TransferPanel onClose={vi.fn()} />);
    const drag = page.getByRole("button", { name: "Drag /Downloads/src.txt to Finder" });
    await expect.element(drag).toBeEnabled();
    await userEvent.dragAndDrop(drag, page.getByText("Transfers"));
    expect(mocks.startDrag).toHaveBeenCalledExactlyOnceWith("opaque-drag-id");
  });

  it("explains when no transfers are active", async () => {
    mocks.snapshots = [];
    await render(<TransferPanel onClose={vi.fn()} />);
    await expect.element(page.getByText("No transfers yet")).toBeVisible();
  });
});
