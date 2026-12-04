import type { ProjectEntry } from "@bigbud/contracts";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { FilePreviewHeader } from "./FilePreviewHeader";
import { renderFilesPanelTree } from "./FilesPanel.tree";
import { BIGBUD_FILES_PANEL_DRAG_MIME } from "./filesPanel.dnd";

const finderDrag = vi.hoisted(() => vi.fn());
const canStartFinderDrag = vi.hoisted(() => vi.fn(() => true));
vi.mock("../transfers/finderPromise", async (importOriginal) => ({
  finderDragRowRect: (await importOriginal<typeof import("../transfers/finderPromise")>())
    .finderDragRowRect,
  canStartFinderDrag,
  dragRemoteItemToFinder: finderDrag,
}));
const entry: ProjectEntry = { path: "docs/file.txt", kind: "file" };

function start(target: Element) {
  const data = new DataTransfer();
  target.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: data }),
  );
  return data;
}

function rectOf(element: Element) {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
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
      expect(row.getAttribute("title")).toBe(
        "Drag into the chat to attach, or drag the name to Finder to download.",
      );
      const handle = row.querySelector<HTMLElement>("[data-finder-promise-name]")!;
      // The native drag starts after an IPC round trip; meanwhile the pointer must not select text.
      expect(getComputedStyle(handle).userSelect).toBe("none");
      expect(start(handle).types).toHaveLength(0);
      expect(finderDrag).toHaveBeenCalledExactlyOnceWith(
        "ssh:fixture",
        "/remote/workspace",
        "docs/file.txt",
        "file.txt",
        "file",
        // The whole row, not just its name: the native drag then shows what the HTML drag shows.
        rectOf(row),
      );
      expect(rectOf(row).width).toBeGreaterThan(rectOf(handle).width);
      expect(start(row).types).toContain(BIGBUD_FILES_PANEL_DRAG_MIME);
      expect(finderDrag).toHaveBeenCalledTimes(1);
    } finally {
      if (old) Object.defineProperty(window, "desktopBridge", old);
      else Reflect.deleteProperty(window, "desktopBridge");
    }
  });

  it("starts the same native drag from the remote file preview header, showing its name", async () => {
    const old = Object.getOwnPropertyDescriptor(window, "desktopBridge");
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { transferBeginFinderDrop: vi.fn() },
    });
    finderDrag.mockClear();
    try {
      await render(
        <FilePreviewHeader
          breadcrumb={[{ id: "file", label: "file.txt" }]}
          absolutePath="/remote/workspace/docs/file.txt"
          workspaceRoot="/remote/workspace"
          executionTargetId="ssh:fixture"
          canNavigateBack={false}
          canNavigateForward={false}
          onNavigateBack={vi.fn()}
          onNavigateForward={vi.fn()}
        />,
      );
      const handle = document.querySelector<HTMLElement>("[data-finder-promise-name]")!;
      expect(start(handle).types).toHaveLength(0);
      expect(finderDrag).toHaveBeenCalledExactlyOnceWith(
        "ssh:fixture",
        "/remote/workspace",
        "docs/file.txt",
        "file.txt",
        "file",
        rectOf(handle),
      );
      expect(rectOf(handle).height).toBeGreaterThan(0);
    } finally {
      if (old) Object.defineProperty(window, "desktopBridge", old);
      else Reflect.deleteProperty(window, "desktopBridge");
    }
  });

  it.each([
    ["an earlier Finder download is still running", "file.txt"],
    ["macOS cannot store the name", "a:b.txt"],
  ])("keeps the in-app drag from a remote name when %s", async (_reason, name) => {
    const old = Object.getOwnPropertyDescriptor(window, "desktopBridge");
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { transferBeginFinderDrop: vi.fn() },
    });
    finderDrag.mockClear();
    canStartFinderDrag.mockReturnValue(false);
    try {
      await render(
        <>
          {renderFilesPanelTree({
            entries: [{ path: `docs/${name}`, kind: "file" }],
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
          <FilePreviewHeader
            breadcrumb={[{ id: "file", label: name }]}
            absolutePath={`/remote/workspace/docs/${name}`}
            workspaceRoot="/remote/workspace"
            executionTargetId="ssh:fixture"
            canNavigateBack={false}
            canNavigateForward={false}
            onNavigateBack={vi.fn()}
            onNavigateForward={vi.fn()}
          />
        </>,
      );
      const handles = document.querySelectorAll<HTMLElement>("[data-finder-promise-name]");
      expect(handles).toHaveLength(2);
      for (const handle of handles) {
        const event = new DragEvent("dragstart", {
          bubbles: true,
          cancelable: true,
          dataTransfer: new DataTransfer(),
        });
        handle.dispatchEvent(event);
        // Not cancelled, so the HTML drag runs and carries the entry the composer accepts.
        expect(event.defaultPrevented).toBe(false);
        expect(JSON.parse(event.dataTransfer!.getData(BIGBUD_FILES_PANEL_DRAG_MIME))).toEqual({
          name,
          path: `/remote/workspace/docs/${name}`,
          entryKind: "file",
          executionTargetId: "ssh:fixture",
          workspaceRoot: "/remote/workspace",
        });
        expect(event.dataTransfer!.types).not.toContain("text/plain");
      }
      expect(canStartFinderDrag).toHaveBeenCalledWith(name);
      expect(finderDrag).not.toHaveBeenCalled();
    } finally {
      canStartFinderDrag.mockReturnValue(true);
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
    // Exact: hovering opens the name's tooltip, whose "/workspace/docs/file.txt" would otherwise
    // become `.last()` when Playwright re-resolves the source on an actionability retry.
    await userEvent.dragAndDrop(page.getByText("file.txt", { exact: true }).last(), target);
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
