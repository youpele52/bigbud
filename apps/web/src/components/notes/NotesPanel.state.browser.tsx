import "../../index.css";

import { NoteId, ProjectId } from "@bigbud/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  notesList: vi.fn(),
  notesGet: vi.fn(),
  notesCreate: vi.fn(),
  notesUpdate: vi.fn(),
  notesDelete: vi.fn(),
  contextMenuShow: vi.fn(),
  dialogsConfirm: vi.fn(),
}));

vi.mock("~/rpc/nativeApi", () => ({
  ensureNativeApi: () => ({
    notes: {
      list: mocks.notesList,
      get: mocks.notesGet,
      create: mocks.notesCreate,
      update: mocks.notesUpdate,
      delete: mocks.notesDelete,
    },
    contextMenu: { show: mocks.contextMenuShow },
    dialogs: { confirm: mocks.dialogsConfirm },
  }),
  readNativeApi: () => undefined,
}));

vi.mock("~/rpc/serverState", () => ({
  useDefaultChatCwd: () => "/workspace",
  useServerConfig: () => null,
}));

vi.mock("~/stores/main", () => ({
  useThreadById: () => null,
  useProjectById: () => ({
    id: ProjectId.make("project-1"),
    cwd: "/workspace",
    name: "Test project",
  }),
}));

vi.mock("~/stores/ui", () => ({
  useUiStateStore: (selector: (state: { selectedProjectId: ProjectId | null }) => unknown) =>
    selector({ selectedProjectId: ProjectId.make("project-1") }),
}));

vi.mock("~/stores/composer", () => ({
  useComposerDraftStore: (selector: (state: { addAnnotation: () => void }) => unknown) =>
    selector({ addAnnotation: () => undefined }),
}));

vi.mock("~/models/editor", () => ({ openPathInPreferredApp: vi.fn() }));

import { useNotesPanelStore } from "~/stores/notes/notesPanel.store";

import { NotesPanelContent } from "./NotesPanel";
import { useNotesPanelState } from "./NotesPanel.logic";

interface NoteRecord {
  noteId: NoteId;
  projectId: ProjectId | null;
  title: string;
  absolutePath: string;
  createdAt: string;
  updatedAt: string;
  content: string;
}

const globalNoteButtonName = /^Global note /;

const globalNote: NoteRecord = {
  noteId: NoteId.make("note-global"),
  projectId: null,
  title: "Global note",
  absolutePath: "/notes/global.md",
  createdAt: "2026-06-09T00:00:00Z",
  updatedAt: "2026-06-09T00:00:00Z",
  content: "Global content",
};

const secondGlobalNote: NoteRecord = {
  noteId: NoteId.make("note-global-2"),
  projectId: null,
  title: "Second global note",
  absolutePath: "/notes/global-2.md",
  createdAt: "2026-06-09T00:00:00Z",
  updatedAt: "2026-06-09T00:00:00Z",
  content: "Second content",
};

const projectNote: NoteRecord = {
  noteId: NoteId.make("note-project"),
  projectId: ProjectId.make("project-1"),
  title: "Project note",
  absolutePath: "/notes/project.md",
  createdAt: "2026-06-09T00:00:00Z",
  updatedAt: "2026-06-09T00:00:00Z",
  content: "Project content",
};

let catalog: NoteRecord[] = [];
let createCount = 0;

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset();
  }
  catalog = [{ ...globalNote }, { ...projectNote }];
  createCount = 0;
  useNotesPanelStore.setState({
    open: false,
    scope: "global",
    selectedNoteId: null,
    previewMode: false,
  });

  mocks.notesList.mockImplementation(async ({ scope }: { scope?: string }) => ({
    notes: catalog
      .filter((note) => (scope === "project" ? note.projectId !== null : note.projectId === null))
      .map((note) => ({
        noteId: note.noteId,
        projectId: note.projectId,
        title: note.title,
        absolutePath: note.absolutePath,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      })),
  }));
  mocks.notesGet.mockImplementation(async ({ noteId }: { noteId: NoteId }) => {
    const found = catalog.find((note) => note.noteId === noteId);
    if (!found) throw new Error("Note not found");
    return found;
  });
  mocks.notesCreate.mockImplementation(
    async ({
      projectId,
      title,
      content,
    }: {
      projectId: ProjectId | null;
      title?: string;
      content: string;
    }) => {
      createCount += 1;
      const created: NoteRecord = {
        noteId: NoteId.make(`note-created-${createCount}`),
        projectId: projectId ?? null,
        title: title ?? "Untitled note",
        absolutePath: `/notes/created-${createCount}.md`,
        createdAt: "2026-06-09T00:00:00Z",
        updatedAt: "2026-06-09T00:00:00Z",
        content,
      };
      catalog.push(created);
      return created;
    },
  );
  mocks.notesUpdate.mockImplementation(
    async ({ noteId, title, content }: { noteId: NoteId; title?: string; content: string }) => {
      const index = catalog.findIndex((note) => note.noteId === noteId);
      const existing = catalog[index];
      if (!existing) throw new Error("Note not found");
      const updated: NoteRecord = {
        ...existing,
        ...(title !== undefined ? { title } : {}),
        content,
      };
      catalog[index] = updated;
      return updated;
    },
  );
  mocks.notesDelete.mockImplementation(async ({ noteId }: { noteId: NoteId }) => {
    catalog = catalog.filter((note) => note.noteId !== noteId);
    return { noteId };
  });
  mocks.contextMenuShow.mockResolvedValue(null);
  mocks.dialogsConfirm.mockResolvedValue(true);
});

async function renderNotesState() {
  const hook = await renderHook(() => useNotesPanelState({ activeThreadId: null }));
  await vi.waitFor(() => expect(mocks.notesList).toHaveBeenCalled());
  await vi.waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

describe("notes panel state machine", () => {
  it("starts with no selected note on the compact list", async () => {
    const hook = await renderNotesState();
    try {
      expect(hook.result.current.selectedNoteId).toBeNull();
      expect(hook.result.current.compactDetailOpen).toBe(false);
      expect(hook.result.current.notes.map((note) => note.title)).toEqual(["Global note"]);
    } finally {
      await hook.unmount();
    }
  });

  it("opens a created note in detail", async () => {
    const hook = await renderNotesState();
    try {
      await hook.result.current.handleCreate();
      await vi.waitFor(() =>
        expect(hook.result.current.selectedNoteId).toBe(NoteId.make("note-created-1")),
      );
      expect(hook.result.current.compactDetailOpen).toBe(true);
    } finally {
      await hook.unmount();
    }
  });

  it("opens a duplicated note in detail", async () => {
    const hook = await renderNotesState();
    try {
      mocks.contextMenuShow.mockResolvedValueOnce("duplicate");
      await hook.result.current.handleNoteContextMenu(globalNote, { x: 0, y: 0 });
      await vi.waitFor(() =>
        expect(hook.result.current.selectedNoteId).toBe(NoteId.make("note-created-1")),
      );
      expect(hook.result.current.compactDetailOpen).toBe(true);
      expect(hook.result.current.selectedNote?.title).toBe("Copy of Global note");
    } finally {
      await hook.unmount();
    }
  });

  it("surfaces a note save error", async () => {
    useNotesPanelStore.setState({ selectedNoteId: globalNote.noteId, previewMode: false });
    const hook = await renderNotesState();
    try {
      await vi.waitFor(() => expect(hook.result.current.selectedContent).toBe("Global content"));
      mocks.notesUpdate.mockRejectedValueOnce(new Error("Failed to save note."));
      hook.result.current.setSelectedContent("Changed content");
      await vi.waitFor(() => expect(hook.result.current.error).toBe("Failed to save note."), {
        timeout: 3000,
      });
    } finally {
      await hook.unmount();
    }
  });

  it("keeps rename in the list instead of jumping to compact detail", async () => {
    catalog.push({ ...secondGlobalNote });
    const hook = await renderNotesState();
    try {
      hook.result.current.setCompactDetailOpen(true);
      await vi.waitFor(() => expect(hook.result.current.compactDetailOpen).toBe(true));

      mocks.contextMenuShow.mockResolvedValueOnce("rename");
      await hook.result.current.handleNoteContextMenu(secondGlobalNote, { x: 0, y: 0 });

      await vi.waitFor(() =>
        expect(hook.result.current.renamingNoteId).toBe(secondGlobalNote.noteId),
      );
      expect(hook.result.current.selectedNoteId).toBe(secondGlobalNote.noteId);
      expect(hook.result.current.compactDetailOpen).toBe(false);
    } finally {
      await hook.unmount();
    }
  });

  it("closes detail and clears selection when deleting the selected note", async () => {
    useNotesPanelStore.setState({ selectedNoteId: globalNote.noteId, previewMode: false });
    const hook = await renderNotesState();
    try {
      hook.result.current.setCompactDetailOpen(true);
      await vi.waitFor(() => expect(hook.result.current.compactDetailOpen).toBe(true));

      mocks.contextMenuShow.mockResolvedValueOnce("delete");
      await hook.result.current.handleNoteContextMenu(globalNote, { x: 0, y: 0 });

      await vi.waitFor(() => expect(hook.result.current.selectedNoteId).toBeNull());
      expect(hook.result.current.compactDetailOpen).toBe(false);
    } finally {
      await hook.unmount();
    }
  });

  it("clears detail selection when switching scope hides the selected note", async () => {
    useNotesPanelStore.setState({ selectedNoteId: globalNote.noteId, previewMode: false });
    const hook = await renderNotesState();
    try {
      hook.result.current.setCompactDetailOpen(true);
      await vi.waitFor(() => expect(hook.result.current.compactDetailOpen).toBe(true));

      hook.result.current.setScope("project");
      await vi.waitFor(() => expect(hook.result.current.resolvedScope).toBe("project"));
      await vi.waitFor(() => expect(hook.result.current.selectedNoteId).toBeNull());
      expect(hook.result.current.compactDetailOpen).toBe(false);
    } finally {
      await hook.unmount();
    }
  });
});

describe("notes panel compact and error visibility", () => {
  it("shows the list initially when no note is selected at compact width", async () => {
    const mounted = await render(
      <div className="flex h-80" style={{ width: 400 }}>
        <NotesPanelContent />
      </div>,
    );
    try {
      await expect.element(page.getByRole("button", { name: globalNoteButtonName })).toBeVisible();
      await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Back to notes" }))
        .not.toBeInTheDocument();
    } finally {
      await mounted.unmount();
    }
  });

  it("shows a note load error in compact detail", async () => {
    mocks.notesGet.mockRejectedValueOnce(new Error("Failed to load note."));
    useNotesPanelStore.setState({ selectedNoteId: globalNote.noteId, previewMode: false });
    const mounted = await render(
      <div className="flex h-80" style={{ width: 400 }}>
        <NotesPanelContent />
      </div>,
    );
    try {
      await page.getByRole("button", { name: globalNoteButtonName }).click();
      await expect.element(page.getByRole("textbox")).toBeVisible();
      await expect.element(page.getByRole("alert")).toHaveTextContent("Failed to load note.");
    } finally {
      await mounted.unmount();
    }
  });

  it("shows a note save error in compact detail", async () => {
    mocks.notesUpdate.mockRejectedValueOnce(new Error("Failed to save note."));
    useNotesPanelStore.setState({ selectedNoteId: globalNote.noteId, previewMode: false });
    const mounted = await render(
      <div className="flex h-80" style={{ width: 400 }}>
        <NotesPanelContent />
      </div>,
    );
    try {
      await page.getByRole("button", { name: globalNoteButtonName }).click();
      const editor = page.getByRole("textbox");
      await expect.element(editor).toBeVisible();
      await editor.click();
      await userEvent.keyboard("!");
      await vi.waitFor(() => expect(mocks.notesUpdate).toHaveBeenCalled(), { timeout: 3000 });
      await expect.element(page.getByRole("alert")).toHaveTextContent("Failed to save note.");
    } finally {
      await mounted.unmount();
    }
  });

  it("keeps a load error visible when the list is collapsed at desktop width", async () => {
    mocks.notesList.mockRejectedValueOnce(new Error("Failed to load notes."));
    useNotesPanelStore.setState({ selectedNoteId: globalNote.noteId, previewMode: false });
    const mounted = await render(
      <div className="flex h-80" style={{ width: 600 }}>
        <NotesPanelContent />
      </div>,
    );
    try {
      const collapse = page.getByRole("button", { name: "Collapse Global notes" });
      await expect.element(collapse).toBeVisible();
      const collapseElement = collapse.element();
      await collapse.click();
      await expect.element(page.getByRole("button", { name: "Expand Global notes" })).toBeVisible();
      await vi.waitFor(() => expect(collapseElement.checkVisibility()).toBe(false));
      await expect.element(page.getByRole("alert")).toHaveTextContent("Failed to load notes.");
    } finally {
      await mounted.unmount();
    }
  });
});
