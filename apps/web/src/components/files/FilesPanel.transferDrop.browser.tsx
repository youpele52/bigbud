import type { ProjectEntry } from "@bigbud/contracts";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { toastManager } from "../ui/toast";
import { renderFilesPanelTree } from "./FilesPanel.tree";

const transferMocks = vi.hoisted(() => ({ download: vi.fn() }));
vi.mock("../transfers/fileTransferActions", () => ({
  downloadRemoteEntryToWorkspace: transferMocks.download,
}));

const source: ProjectEntry = { path: "source.txt", kind: "file" };
const destination: ProjectEntry = { path: "folder", kind: "directory" };

function dispatchDrop(sourceName: string, destinationName: string) {
  const sourceRow = page.getByRole("button", { name: sourceName }).element();
  const destinationRow = page.getByRole("button", { name: destinationName }).element();
  const dataTransfer = new DataTransfer();
  sourceRow.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }),
  );
  destinationRow.dispatchEvent(
    new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }),
  );
  destinationRow.dispatchEvent(
    new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }),
  );
}

function tree(
  entry: ProjectEntry,
  targetId: string,
  remote = true,
  root = `/workspace/${targetId ?? "local"}`,
) {
  return renderFilesPanelTree({
    entries: [entry],
    depth: 0,
    workspaceRoot: root,
    previewPath: null,
    resolvedTheme: "light",
    expandedDirectories: {},
    directoryStateByPath: {},
    remote,
    ...(targetId ? { executionTargetId: targetId } : {}),
    onToggleDirectory: vi.fn(),
    onOpenFile: vi.fn(),
    onOpenContextMenu: vi.fn(),
  });
}

describe("remote Files panel transfer drop", () => {
  it("refuses and explains remote-to-remote drops", async () => {
    const add = vi.spyOn(toastManager, "add").mockReturnValue("transfer-warning");
    try {
      await render(
        <div>
          {tree(source, "remote-a")}
          {tree(destination, "remote-b")}
        </div>,
      );
      dispatchDrop("source.txt", "folder");
      await vi.waitFor(() =>
        expect(add).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "warning",
            description:
              "Copying between two remote workspaces isn't supported yet. Download it first, then upload.",
          }),
        ),
      );
    } finally {
      add.mockRestore();
    }
  });

  it("routes a remote row dropped on a local folder to a workspace download", async () => {
    transferMocks.download.mockClear();
    await render(
      <div>
        {tree(source, "remote-a")}
        {tree(destination, "", false, "/local/project")}
      </div>,
    );
    dispatchDrop("source.txt", "folder");
    await vi.waitFor(() =>
      expect(transferMocks.download).toHaveBeenCalledWith({
        sourceTargetId: "remote-a",
        sourceRoot: "/workspace/remote-a",
        sourceRelativePath: "source.txt",
        destinationTargetId: "local",
        destinationRoot: "/local/project",
        destinationRelativePath: "folder",
      }),
    );
  });
});
