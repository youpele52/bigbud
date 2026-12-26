import "../../index.css";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  snapshots: [] as Array<Record<string, unknown>>,
  controlTransfer: vi.fn(),
  clearHistory: vi.fn(),
  dragId: null as string | null,
  canRegisterDrag: false,
  dragListeners: new Set<() => void>(),
  startDrag: vi.fn((_dragId: string) => true),
  registerDrag: vi.fn(async () => "opaque-drag-id"),
  removeHostFiles: vi.fn(),
  openItem: vi.fn(),
  isBrowserUploadActive: vi.fn((_transferId: string) => false),
}));

vi.mock("../chat/common/VscodeEntryIcon", () => ({
  VscodeEntryIcon: ({ kind }: { kind: string }) => <span data-entry-icon-kind={kind} />,
}));
vi.mock("./removeHostTransferFiles", () => ({
  removeHostTransferFiles: mocks.removeHostFiles,
}));
vi.mock("./transferStore", () => ({
  useTransferSnapshots: () => mocks.snapshots,
  controlTransfer: mocks.controlTransfer,
  clearTransferHistory: mocks.clearHistory,
}));
vi.mock("./browserUpload.sessions", () => ({
  isBrowserUploadActive: mocks.isBrowserUploadActive,
}));
vi.mock("./fileTransferActions", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.dragListeners.add(listener);
    return () => {
      mocks.dragListeners.delete(listener);
    };
  };
  return {
    canRegisterPublishedTransferDrag: () => mocks.canRegisterDrag,
    getTransferDownloadGrantId: () => (mocks.canRegisterDrag ? "destination-grant" : undefined),
    registerPublishedTransferDrag: mocks.registerDrag,
    startPublishedTransferDrag: (_transferId: string, _path: string, dragId: string) =>
      mocks.startDrag(dragId),
    usePublishedTransferDragId: () => useSyncExternalStore(subscribe, () => mocks.dragId),
  };
});

vi.mock("./TransferPanel.open", () => ({ openCompletedTransferItem: mocks.openItem }));

import { TransferPanel } from "./TransferPanel";

const runningTransfer = {
  transferId: "0123456789abcdef0123456789abcdef",
  state: "running",
  bytesDone: 50,
  bytesTotal: 100,
  filesDone: 1,
  filesTotal: 1,
  savedByDelta: 0,
  warnings: [],
  published: [],
};

describe("TransferPanel", () => {
  beforeEach(() => {
    mocks.canRegisterDrag = false;
    mocks.dragId = null;
    mocks.isBrowserUploadActive.mockReset().mockReturnValue(false);
  });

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
    await expect
      .element(page.getByRole("region", { name: "Transfers", exact: true }))
      .toBeVisible();
    const ongoing = page.getByRole("region", { name: "Ongoing transfers" });
    await expect.element(ongoing.getByText("50.00 B / 100.00 B · 5s remaining")).toBeVisible();
    await expect
      .element(page.getByRole("region", { name: "Transfer issues" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: /^Completed\b/ }))
      .not.toBeInTheDocument();
    const progress = ongoing.getByRole("progressbar");
    await expect.element(progress).toHaveAttribute("aria-valuenow", "50");
    await expect.element(ongoing.getByText("25 B / 100 B")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Pause transfer" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Cancel transfer" })).toBeVisible();
    const cleanup = page.getByRole("button", {
      name: "Remove bigbud transfer files on remote-a",
    });
    const storage = page.getByRole("button", { name: "Transfer storage", exact: true });
    await expect.element(storage).toHaveAttribute("aria-expanded", "false");
    await expect.element(cleanup).not.toBeInTheDocument();
    await userEvent.click(storage);
    await expect.element(cleanup).toBeVisible();
    await expect
      .element(page.getByText("Only transfer staging files are removed; published files are kept."))
      .toBeVisible();
    await userEvent.click(cleanup);
    expect(mocks.removeHostFiles).toHaveBeenCalledExactlyOnceWith("remote-a");
  });

  it("shows a partial open-ended bar when the total size is unknown", async () => {
    mocks.snapshots = [{ ...runningTransfer, bytesDone: 0, bytesTotal: 0 }];
    await render(<TransferPanel onClose={vi.fn()} />);
    const progress = page.getByRole("progressbar");
    await expect.element(progress).not.toHaveAttribute("aria-valuenow");
    const track = progress.element().querySelector('[data-slot="progress-track"]')!;
    const fill = track.querySelector('[data-slot="progress-indicator"]')!;
    const ratio = fill.getBoundingClientRect().width / track.getBoundingClientRect().width;
    expect(ratio).toBeCloseTo(1 / 3, 1);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    expect(getComputedStyle(fill).animationName).toBe(reduced ? "none" : "breathe");
  });

  it("folds completed transfers newest first without hiding active transfers", async () => {
    const now = Date.now();
    const earlier = new Date(now - 2.5 * 60 * 60 * 1000).toISOString();
    const later = new Date(now - 15.5 * 60 * 1000).toISOString();
    const base = {
      bytesDone: 10,
      bytesTotal: 10,
      filesDone: 1,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    };
    const published = [
      { sourcePath: "README", destinationPath: "/Downloads/README", renamed: false },
    ];
    mocks.snapshots = [
      { ...base, transferId: "a", state: "done", completedAt: earlier, published },
      { ...base, transferId: "b", state: "running", bytesDone: 5 },
      { ...base, transferId: "d", state: "paused", filesTotal: 7 },
      { ...base, transferId: "e", state: "failed", reason: "Connection lost" },
      { ...base, transferId: "g", state: "cancelled", published },
      { ...base, transferId: "f", state: "outcomeUnknown", reason: "Remote status unavailable" },
      {
        ...base,
        transferId: "c",
        state: "doneWithWarnings",
        filesDone: 8,
        filesTotal: 8,
        completedAt: later,
        published: [
          {
            sourcePath: "project.assets",
            destinationPath: "/Downloads/project.assets",
            kind: "directory",
            sizeBytes: 2048,
            renamed: false,
          },
          {
            sourcePath: "lazysetup.png",
            destinationPath: "/Downloads/lazysetup.png",
            sizeBytes: 128,
            renamed: false,
          },
          { sourcePath: "Images", destinationPath: "/Downloads/Images", renamed: false },
        ],
      },
    ];
    const onClose = vi.fn();
    const screen = await render(<TransferPanel onClose={onClose} />);
    const completed = page.getByRole("button", { name: /^Completed\b/ });
    const pauseAll = page.getByRole("button", { name: "Pause all" });
    const cancelAll = page.getByRole("button", { name: "Cancel all" });
    const tray = page.getByRole("region", { name: "Transfers", exact: true });
    const ongoing = tray.getByRole("region", { name: "Ongoing transfers" });
    await expect.element(ongoing.getByRole("button", { name: "Pause transfer" })).toBeVisible();
    const issues = tray.getByRole("region", { name: "Transfer issues" });
    await expect.element(issues.getByText("Connection lost")).toBeVisible();

    await userEvent.click(completed);
    for (const [name, kind, completedAt, metadata] of [
      ["project.assets", "directory", later, "2.00 KiB · 15m"],
      ["lazysetup.png", "file", later, "128.00 B · 15m"],
      ["Images", "directory", later, "15m"],
      ["README", "file", earlier, "2h"],
    ] as const) {
      const nameLocator = page.getByText(name, { exact: true });
      await expect.element(nameLocator).toBeVisible();
      const row = nameLocator.element().closest("li")!;
      expect(
        row.querySelector("[data-entry-icon-kind]")?.getAttribute("data-entry-icon-kind"),
      ).toBe(kind);
      expect(row.querySelector("p")?.textContent).toBe(metadata);
      expect(row.textContent).not.toContain(`/Downloads/${name}`);
      expect(row.querySelector("time")?.dateTime).toBe(completedAt);
    }
    const folder = page.getByRole("button", { name: "Open project.assets" });
    const panel = folder.element().closest('[data-slot="collapsible-panel"]')!;
    await expect
      .poll(() => panel.getBoundingClientRect().height)
      .toBeGreaterThanOrEqual(panel.scrollHeight);
    await userEvent.hover(folder);
    await expect
      .element(page.getByText("/Downloads/project.assets", { exact: true }))
      .toBeVisible();
    await userEvent.click(folder);
    expect(mocks.openItem).toHaveBeenLastCalledWith(
      expect.objectContaining({ transferId: "c" }),
      "/Downloads/project.assets",
      "directory",
    );
    await userEvent.click(page.getByRole("button", { name: "Open lazysetup.png" }));
    expect(mocks.openItem).toHaveBeenLastCalledWith(
      expect.objectContaining({ transferId: "c" }),
      "/Downloads/lazysetup.png",
      undefined,
    );
    const clearHistory = page.getByRole("button", { name: "Clear history" });
    await userEvent.hover(clearHistory);
    const colorProbe = document.createElement("span");
    colorProbe.style.color = "var(--destructive)";
    const button = clearHistory.element();
    button.append(colorProbe);
    await expect
      .poll(() => getComputedStyle(button.querySelector("svg")!).color)
      .toBe(getComputedStyle(colorProbe).color);
    await userEvent.click(clearHistory);
    expect(mocks.clearHistory).toHaveBeenCalledOnce();
    mocks.snapshots = mocks.snapshots.map((snapshot) =>
      snapshot.state === "running" || snapshot.state === "paused"
        ? { ...snapshot, state: "done", completedAt: later }
        : snapshot,
    );
    await screen.rerender(<TransferPanel onClose={onClose} />);
    await expect.element(pauseAll).not.toBeInTheDocument();
    await expect.element(cancelAll).not.toBeInTheDocument();
    await expect.element(completed).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(completed);
    await expect.element(completed).toHaveAttribute("aria-expanded", "false");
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
    await userEvent.click(page.getByRole("button", { name: /^Completed\b/ }));
    await expect.element(page.getByText("Completion time unavailable")).toBeVisible();
    await userEvent.click(page.getByText("Transfer warnings"));
    await expect.element(page.getByText("docs/link:")).toBeVisible();
    await expect.element(page.getByText("Skipped: unsafe link target.")).toBeVisible();
  });

  it("resumes paused transfers and hides drag-out without signed authorization", async () => {
    const { transferId } = runningTransfer;
    mocks.snapshots = [{ ...runningTransfer, state: "paused", filesTotal: 2 }];
    await render(<TransferPanel onClose={vi.fn()} />);
    await expect.element(page.getByRole("button", { name: "Pause all" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Cancel all" })).toBeVisible();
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
    await userEvent.click(page.getByRole("button", { name: /^Completed\b/ }));
    const drag = page.getByRole("button", { name: "Drag src.txt to Finder" });
    await expect.element(page.getByText("src.txt", { exact: true })).toBeVisible();
    await expect.element(drag).not.toBeInTheDocument();
  });

  it("shows the handle only after registration and starts native drag with its opaque ID", async () => {
    const transferId = "3123456789abcdef0123456789abcdef";
    mocks.canRegisterDrag = true;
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
    await userEvent.click(page.getByRole("button", { name: /^Completed\b/ }));
    const drag = page.getByRole("button", { name: "Drag src.txt to Finder" });
    await expect.element(page.getByText("src.txt", { exact: true })).toBeVisible();
    await expect.element(drag).not.toBeInTheDocument();
    mocks.dragId = "opaque-drag-id";
    for (const listener of mocks.dragListeners) listener();
    await expect.element(drag).toBeEnabled();
    const panel = drag.element().closest('[data-slot="collapsible-panel"]')!;
    await expect
      .poll(() => panel.getBoundingClientRect().height)
      .toBeGreaterThanOrEqual(panel.scrollHeight);
    await userEvent.dragAndDrop(drag, page.getByText("Transfers", { exact: true }));
    expect(mocks.startDrag).toHaveBeenCalledExactlyOnceWith("opaque-drag-id");
  });

  it.each([[], ["done"], ["cancelled"]].map((states) => ({ states })))(
    "hides all sections without entries ($states)",
    async ({ states }) => {
      mocks.snapshots = states.map((state) => ({ state, published: [], warnings: [] }));
      await render(<TransferPanel onClose={vi.fn()} />);
      await expect.element(page.getByText("No transfers yet")).toBeVisible();
      await expect
        .element(page.getByRole("region", { name: "Ongoing transfers" }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("region", { name: "Transfer issues" }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: /^Completed\b/ }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Transfer storage" }))
        .not.toBeInTheDocument();
      await expect.element(page.getByRole("button", { name: "Pause all" })).not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Cancel all" }))
        .not.toBeInTheDocument();
    },
  );

  it("hides pause controls for browser uploads while keeping ongoing bulk cancel", async () => {
    mocks.isBrowserUploadActive.mockImplementation((id) => id === runningTransfer.transferId);
    mocks.snapshots = [runningTransfer];

    await render(<TransferPanel onClose={vi.fn()} />);

    await expect.element(page.getByRole("button", { name: "Pause all" })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Pause transfer" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Cancel all" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Cancel transfer" })).toBeVisible();
  });
});
