import type { ProjectEntry } from "@bigbud/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { DirectoryState } from "./FilesPanel.shared";
import { renderFilesPanelTree } from "./FilesPanel.tree";

function makeDirectoryState(
  entries: ReadonlyArray<ProjectEntry>,
  loading: boolean,
): DirectoryState {
  return {
    entries,
    loading,
    error: null,
  };
}

describe("renderFilesPanelTree", () => {
  it("keeps cached nested entries visible during background refresh", () => {
    const markup = renderToStaticMarkup(
      <div>
        {renderFilesPanelTree({
          entries: [{ path: "docs", kind: "directory" }],
          depth: 0,
          workspaceRoot: "/tmp/workspace",
          previewPath: null,
          resolvedTheme: "dark",
          expandedDirectories: { docs: true },
          directoryStateByPath: {
            docs: makeDirectoryState(
              [{ path: "docs/readme.md", kind: "file", parentPath: "docs" }],
              true,
            ),
          },
          onToggleDirectory: () => undefined,
          onOpenFile: () => undefined,
          onOpenContextMenu: () => undefined,
        })}
      </div>,
    );

    expect(markup).toContain("readme.md");
    expect(markup).not.toContain("Loading...");
  });

  it("shows nested loading placeholder on first load without cached entries", () => {
    const markup = renderToStaticMarkup(
      <div>
        {renderFilesPanelTree({
          entries: [{ path: "docs", kind: "directory" }],
          depth: 0,
          workspaceRoot: "/tmp/workspace",
          previewPath: null,
          resolvedTheme: "dark",
          expandedDirectories: { docs: true },
          directoryStateByPath: {
            docs: makeDirectoryState([], true),
          },
          onToggleDirectory: () => undefined,
          onOpenFile: () => undefined,
          onOpenContextMenu: () => undefined,
        })}
      </div>,
    );

    expect(markup).toContain("Loading...");
  });

  it("marks an undecodable name read only with the reason", () => {
    // A non-UTF-8 file name opens read only (E4d), so only an undecodable folder is inert.
    const markup = renderToStaticMarkup(
      <div>
        {renderFilesPanelTree({
          entries: [
            { path: "caf\\xE9.txt", kind: "file", nameNotUtf8: true },
            { path: "bad\\xFFdir", kind: "directory", nameNotUtf8: true },
            { path: "plain.txt", kind: "file" },
          ],
          depth: 0,
          workspaceRoot: "/tmp/workspace",
          previewPath: null,
          resolvedTheme: "dark",
          expandedDirectories: {},
          directoryStateByPath: {},
          onToggleDirectory: () => undefined,
          onOpenFile: () => undefined,
          onOpenContextMenu: () => undefined,
        })}
      </div>,
    );

    expect(markup).toContain("caf\\xE9.txt");
    expect(markup.match(/aria-disabled="true"/g)).toHaveLength(1);
    expect(markup).toMatch(/aria-disabled="true"[^>]*>(?:(?!<button).)*bad\\xFFdir/s);
    expect(markup.match(/draggable="false"/g)).toHaveLength(2);
    expect(markup.match(/Read only/g)).toHaveLength(2);
    expect(markup).toContain("isn&#x27;t valid UTF-8");
  });
});
