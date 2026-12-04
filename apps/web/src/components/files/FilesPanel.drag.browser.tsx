import type { ProjectEntry } from "@bigbud/contracts";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { FilePreviewHeader } from "./FilePreviewHeader";
import { renderFilesPanelTree } from "./FilesPanel.tree";
import { BIGBUD_FILES_PANEL_DRAG_MIME } from "./filesPanel.dnd";

const finderDrag = vi.hoisted(() => vi.fn());
vi.mock("../transfers/finderPromise", () => ({ dragRemoteItemToFinder: finderDrag }));
const entry: ProjectEntry = { path: "docs/file.txt", kind: "file" };

function start(target: Element) {
  const data = new DataTransfer();
  target.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: data }),
  );
  return data;
}

describe("Files drag sources", () => {
  it("keeps remote row paths out of external plain-text drag data and explains the tray path", async () => {
    let dragData: { types: string[]; plainText: string; payload: string } | undefined;
    await render(
      <div
        onDragStart={(event) => {
          dragData = {
            types: Array.from(event.dataTransfer.types),
            plainText: event.dataTransfer.getData("text/plain"),
            payload: event.dataTransfer.getData(BIGBUD_FILES_PANEL_DRAG_MIME),
          };
        }}
      >
        {renderFilesPanelTree({
          entries: [entry],
          depth: 0,
          workspaceRoot: "/remote/workspace",
          previewPath: null,
          resolvedTheme: "light",
          expandedDirectories: {},
          directoryStateByPath: {},
          remote: true,
          executionTargetId: "remote-a",
          onToggleDirectory: vi.fn(),
          onOpenFile: vi.fn(),
          onOpenContextMenu: vi.fn(),
        })}
      </div>,
    );

    const row = page.getByRole("button", { name: "file.txt" });
    await expect
      .element(row)
      .toHaveAttribute(
        "title",
        "To drag this file to Finder, download it first, then drag it from Transfers.",
      );
    row.element().dispatchEvent(
      new DragEvent("dragstart", {
        bubbles: true,
        cancelable: true,
        dataTransfer: new DataTransfer(),
      }),
    );
    expect(dragData?.types).toContain(BIGBUD_FILES_PANEL_DRAG_MIME);
    expect(dragData?.types).not.toContain("text/plain");
    expect(dragData?.plainText).toBe("");
    expect(JSON.parse(dragData?.payload ?? "{}")).toMatchObject({
      path: "/remote/workspace/docs/file.txt",
      executionTargetId: "remote-a",
    });
  });
  it("starts a Finder promise from the remote name without exporting path text, and keeps the row's internal drag", async () => {
    const old = Object.getOwnPropertyDescriptor(window, "desktopBridge");
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { transferBeginFinderDrop: vi.fn() },
    });
    try {
      await render(
        <>
          {renderFilesPanelTree({
            entries: [entry],
            depth: 0,
            workspaceRoot: "/remote/workspace",
            previewPath: null,
            resolvedTheme: "light",
            expandedDirectories: {},
            directoryStateByPath: {},
            remote: true,
            executionTargetId: "ssh:fixture",
            onToggleDirectory: vi.fn(),
            onOpenFile: vi.fn(),
            onOpenContextMenu: vi.fn(),
          })}
        </>,
      );
      const row = page.getByRole("button", { name: "file.txt" }).element();
      expect(start(row.querySelector("[data-finder-promise-name]")!).types).toHaveLength(0);
      expect(finderDrag).toHaveBeenCalledExactlyOnceWith(
        "ssh:fixture",
        "/remote/workspace",
        "docs/file.txt",
        "file.txt",
        "file",
      );
      expect(start(row).types).toContain(BIGBUD_FILES_PANEL_DRAG_MIME);
      expect(finderDrag).toHaveBeenCalledTimes(1);
    } finally {
      if (old) Object.defineProperty(window, "desktopBridge", old);
      else Reflect.deleteProperty(window, "desktopBridge");
    }
  });

  it("offers copy and an absolute path from the tree and preview", async () => {
    const received: Array<{ effect: string; path: string; payload: string }> = [];
    const dropped = vi.fn();
    await render(
      <div
        onDragStart={(event) => {
          received.push({
            effect: event.dataTransfer.effectAllowed,
            path: event.dataTransfer.getData("text/plain"),
            payload: event.dataTransfer.getData(BIGBUD_FILES_PANEL_DRAG_MIME),
          });
        }}
      >
        {renderFilesPanelTree({
          entries: [entry],
          depth: 0,
          workspaceRoot: "/workspace",
          previewPath: null,
          resolvedTheme: "light",
          expandedDirectories: {},
          directoryStateByPath: {},
          onToggleDirectory: vi.fn(),
          onOpenFile: vi.fn(),
          onOpenContextMenu: vi.fn(),
        })}
        <FilePreviewHeader
          breadcrumb={[{ id: "file", label: "file.txt" }]}
          absolutePath="/workspace/docs/file.txt"
          canNavigateBack={false}
          canNavigateForward={false}
          onNavigateBack={vi.fn()}
          onNavigateForward={vi.fn()}
        />
        <div
          style={{ marginTop: 100, width: 200, height: 100 }}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }}
          onDrop={(event) => {
            event.preventDefault();
            dropped(event.dataTransfer.dropEffect);
          }}
        >
          Drop here
        </div>
      </div>,
    );

    const target = page.getByText("Drop here");
    await userEvent.dragAndDrop(page.getByRole("button", { name: "file.txt" }), target);
    await userEvent.dragAndDrop(page.getByText("file.txt").last(), target);
    expect(dropped).toHaveBeenCalledTimes(2);
    expect(dropped).toHaveBeenNthCalledWith(1, "copy");
    expect(dropped).toHaveBeenNthCalledWith(2, "copy");
    expect(received).toHaveLength(2);
    for (const drag of received) {
      expect(drag.effect).toBe("copy");
      expect(drag.path).toBe("/workspace/docs/file.txt");
      expect(JSON.parse(drag.payload)).toEqual({
        name: "file.txt",
        path: "/workspace/docs/file.txt",
        entryKind: "file",
      });
    }
  });
});
