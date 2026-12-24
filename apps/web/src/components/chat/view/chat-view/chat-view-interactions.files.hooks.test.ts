import { describe, expect, it, vi } from "vitest";

import { attachPathReference } from "./chat-view-interactions.files.hooks";

const makeBase = () => {
  const addComposerFile = vi.fn();
  return {
    base: { composerFilesRef: { current: [] }, composerImages: [], addComposerFile } as never,
    addComposerFile,
  };
};

describe("attachPathReference", () => {
  it("keeps plain Files-panel drops as path references without workspace identity", () => {
    const { base, addComposerFile } = makeBase();
    attachPathReference(base, { name: "a.ts", path: "/repo/a.ts", entryKind: "file" });
    const file = addComposerFile.mock.calls[0]![0];
    expect(file).toMatchObject({
      attachmentMode: "path-reference",
      filePath: "/repo/a.ts",
      entryKind: "file",
    });
    expect(file).not.toHaveProperty("workspaceItem");
  });

  it.each([
    { kind: "note", id: "note-1", projectId: null },
    { kind: "kanban-card", id: "card-1", projectId: "project-1" },
  ] as const)("carries $kind identity with the absolute path", (workspaceItem) => {
    const { base, addComposerFile } = makeBase();
    attachPathReference(base, {
      name: "Item.md",
      path: "/state/item.md",
      entryKind: "file",
      workspaceItem,
    });
    expect(addComposerFile.mock.calls[0]![0]).toMatchObject({
      attachmentMode: "path-reference",
      filePath: "/state/item.md",
      workspaceItem,
    });
  });
});
