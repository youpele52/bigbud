import "../../index.css";

import { NoteId, ThreadId } from "@bigbud/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { stubMarkdownFormattingBridge } from "../../lib/markdownEditors.browser-helpers";
import { useNotesPanelStore } from "~/stores/notes/notesPanel.store";
import { NotesPanelContent } from "./NotesPanel";

const mocks = vi.hoisted(() => ({ update: vi.fn(), showContextMenu: vi.fn() }));
const note = {
  noteId: NoteId.make("note-1"),
  projectId: null,
  title: "Example note",
  absolutePath: "/notes/example.md",
  createdAt: "2026-06-09T00:00:00Z",
  updatedAt: "2026-06-09T00:00:00Z",
};

vi.mock("~/rpc/nativeApi", () => ({
  ensureNativeApi: () => ({
    notes: {
      list: async () => ({ notes: [note] }),
      get: async () => ({ ...note, content: "same\nsame" }),
      update: mocks.update,
    },
    contextMenu: { show: mocks.showContextMenu },
  }),
  readNativeApi: () => undefined,
}));
vi.mock("~/rpc/serverState", () => ({
  useDefaultChatCwd: () => "/workspace",
  useServerConfig: () => null,
}));

beforeEach(() => {
  mocks.update.mockReset().mockResolvedValue(note);
  mocks.showContextMenu.mockReset().mockResolvedValue(null);
  useNotesPanelStore.setState({
    scope: "global",
    selectedNoteId: note.noteId,
    previewMode: false,
  });
});
afterEach(() => vi.unstubAllGlobals());

async function mountNote() {
  await render(
    <div className="flex h-96" style={{ width: 700 }}>
      <NotesPanelContent activeThreadId={ThreadId.make("thread-1")} />
    </div>,
  );
  const textbox = page.getByRole("textbox");
  await expect.element(textbox).toHaveValue("same\nsame");
  const textarea = textbox.element() as HTMLTextAreaElement;
  textarea.focus();
  textarea.setSelectionRange(5, 9);
  return textarea;
}

it("formats a note, saves it and annotates the selected line from the desktop menu", async () => {
  const menu = stubMarkdownFormattingBridge();
  const textarea = await mountNote();
  expect(menu.rightClick(textarea)?.document?.canAnnotate).toBe(true);
  // The native menu must open, since it holds spelling, cut, copy and paste.
  expect(mocks.showContextMenu).not.toHaveBeenCalled();
  menu.choose("annotate");
  await expect.element(page.getByText("Line 2")).toBeVisible();
  expect(textarea.value).toBe("same\nsame");

  menu.rightClick(textarea);
  menu.choose("quote");
  await expect.element(page.getByRole("textbox").first()).toHaveValue("same\n> same");
  await vi.waitFor(
    () => expect(JSON.stringify(mocks.update.mock.lastCall)).toContain("same\\n> same"),
    { timeout: 3000 },
  );
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.element(page.getByRole("textbox").first()).toHaveValue("same\nsame");
});

it("keeps the annotate menu in the browser version", async () => {
  const textarea = await mountNote();
  textarea.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(mocks.showContextMenu).toHaveBeenCalledOnce());
});
