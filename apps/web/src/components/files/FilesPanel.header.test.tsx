import { Folder03Icon } from "@hugeicons/core-free-icons";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("~/config/env", () => ({ isElectron: true }));

import { FilesPanelHeader } from "./FilesPanel.header";

describe("FilesPanel top header", () => {
  it("keeps the recent folders button without the inner heading or preview control", () => {
    const markup = renderToStaticMarkup(<FilesPanelHeader />);
    expect(markup).not.toContain("Files</p>");
    expect(markup).toContain('aria-label="Recent files"');
    expect(markup).toContain("drag-region");
    expect(markup.match(/<button/g)).toHaveLength(1);
  });

  it("renders Folder03 as an accessible no-drag icon in the drag-region header", () => {
    const markup = renderToStaticMarkup(
      <FilesPanelHeader
        treeControl={{
          "aria-controls": "files-tree",
          "aria-expanded": false,
          onClick: () => {},
        }}
      />,
    );
    expect(markup).toContain("drag-region");
    expect(markup).toContain("[-webkit-app-region:no-drag]");
    expect(markup).toContain('aria-label="Keep file tree open"');
    expect(markup).toContain('aria-controls="files-tree"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain(String(Folder03Icon[0]?.[1].d));
  });

  it.each([false, true])("shows the keep-open toggle state when kept open is %s", (keptOpen) => {
    const markup = renderToStaticMarkup(
      <FilesPanelHeader keptOpen={keptOpen} treeControl={{ "aria-expanded": keptOpen }} />,
    );
    const toggle = markup.match(/<button[^>]*data-files-tree-toggle[^>]*>/)?.[0];
    expect(markup).toContain(
      `aria-label="${keptOpen ? "Close file tree" : "Keep file tree open"}"`,
    );
    expect(markup).toContain(`aria-pressed="${keptOpen}"`);
    expect(toggle).toBeDefined();
    expect(toggle?.includes("bg-accent")).toBe(keptOpen);
    expect(markup).not.toContain("lucide-pin");
    expect(markup).not.toContain("Close files tree");
  });
});
