import "../../index.css";

import type { ProjectEntry } from "@bigbud/contracts";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { FILE_EDIT_READ_ONLY_COPY } from "./fileEditEligibility";
import { renderFilesPanelTree } from "./FilesPanel.tree";

const entries: ProjectEntry[] = [
  { path: "bad\\xFFdir", kind: "directory", nameNotUtf8: true },
  { path: "caf\\xE9.txt", kind: "file", nameNotUtf8: true },
  { path: "My Notes ü — $(x).txt", kind: "file" },
];

describe("undecodable names in the Files tree (E4a)", () => {
  it("shows them read only and never opens, expands or offers actions for them", async () => {
    const onOpenFile = vi.fn();
    const onToggleDirectory = vi.fn();
    const onOpenContextMenu = vi.fn();
    await render(
      <div className="w-80">
        {renderFilesPanelTree({
          entries,
          depth: 0,
          workspaceRoot: "/srv/project",
          previewPath: null,
          resolvedTheme: "light",
          expandedDirectories: {},
          directoryStateByPath: {},
          onToggleDirectory,
          onOpenFile,
          onOpenContextMenu,
        })}
      </div>,
    );

    const file = page.getByRole("button", { name: /caf\\xE9\.txt/ });
    await expect.element(file).toHaveAttribute("aria-disabled", "true");
    await expect.element(file).toHaveAttribute("title", FILE_EDIT_READ_ONLY_COPY.nameNotUtf8);
    // `aria-disabled` keeps the row focusable for its tooltip; force the clicks through it.
    await userEvent.click(file, { force: true });
    await userEvent.dblClick(file, { force: true });
    await userEvent.click(file, { button: "right", force: true });
    await userEvent.click(page.getByRole("button", { name: /bad\\xFFdir/ }), { force: true });
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(onToggleDirectory).not.toHaveBeenCalled();
    expect(onOpenContextMenu).not.toHaveBeenCalled();

    // A valid Unicode name with shell metacharacters stays an ordinary, openable file.
    const notes = page.getByRole("button", { name: /My Notes ü/ });
    await expect.element(notes).not.toHaveAttribute("aria-disabled");
    await userEvent.click(notes);
    expect(onOpenFile).toHaveBeenCalledWith(entries[2]);
  });
});
