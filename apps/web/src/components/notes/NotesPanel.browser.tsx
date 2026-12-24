import "../../index.css";

import { NoteId } from "@bigbud/contracts";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { NotesPanelContent } from "./NotesPanel";

vi.mock("./NotesPanel.logic", () => ({
  useNotesPanelState: function useNotesPanelState() {
    const [compactDetailOpen, setCompactDetailOpen] = useState(false);
    const [selectedContent, setSelectedContent] = useState("Note content");
    const note = {
      noteId: NoteId.make("example-note"),
      projectId: null,
      title: "Example note",
      absolutePath: "/notes/example.md",
      updatedAt: "2026-06-09T00:00:00Z",
    };

    return {
      compactDetailOpen,
      notes: [note],
      previewMode: false,
      resolvedScope: "global",
      selectedContent,
      selectedNote: note,
      selectedNoteId: note.noteId,
      setCompactDetailOpen,
      setSelectedContent,
      setSelectedNoteId: () => {},
    };
  },
}));

it("folds the list into a strip at compact widths and hides it below 250px", async () => {
  const mounted = await render(
    <div data-testid="notes-panel" className="flex h-80" style={{ width: 479 }}>
      <NotesPanelContent />
    </div>,
  );
  try {
    const panel = page.getByTestId("notes-panel").element() as HTMLDivElement;
    const list = page.getByRole("button", { name: "Example note" });
    const editor = page.getByRole("textbox");
    const back = page.getByRole("button", { name: "Back to notes" });
    const expand = page.getByRole("button", { name: "Expand Global notes" });

    await expect.element(list).toBeVisible();
    await expect.element(editor).not.toBeInTheDocument();

    await list.click();
    await expect.element(list).not.toBeInTheDocument();
    await expect.element(editor).toBeVisible();
    await expect.element(expand).toBeVisible();
    await expect.element(back).not.toBeInTheDocument();
    await editor.fill("Updated note");

    panel.style.width = "480px";
    await expect.element(list).toBeVisible();
    await expect.element(editor).toBeVisible();
    await expect.element(back).not.toBeInTheDocument();
    await expect.element(expand).not.toBeInTheDocument();

    panel.style.width = "250px";
    await expect.element(list).not.toBeInTheDocument();
    await expect.element(expand).toBeVisible();
    await expect.element(back).not.toBeInTheDocument();
    const stripRoot = expand.element().parentElement?.parentElement;
    expect(stripRoot?.textContent).toContain("Global notes");
    expect(stripRoot?.textContent).toContain("1");
    await expand.click();
    await expect.element(list).toBeVisible();
    await expect.element(editor).not.toBeInTheDocument();

    await list.click();
    panel.style.width = "249px";
    await expect.element(expand).not.toBeInTheDocument();
    await expect.element(editor).toHaveValue("Updated note");
    await back.click();
    await expect.element(list).toBeVisible();
    await expect.element(editor).not.toBeInTheDocument();

    await list.click();
    await expect.element(editor).toHaveValue("Updated note");
  } finally {
    await mounted.unmount();
  }
});
