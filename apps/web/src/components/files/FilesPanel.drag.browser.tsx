import type { ProjectEntry } from "@bigbud/contracts";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { FilePreviewHeader } from "./FilePreviewHeader";
import { renderFilesPanelTree } from "./FilesPanel.tree";
import { BIGBUD_FILES_PANEL_DRAG_MIME } from "./filesPanel.dnd";

const entry: ProjectEntry = { path: "docs/file.txt", kind: "file" };

describe("Files drag sources", () => {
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
