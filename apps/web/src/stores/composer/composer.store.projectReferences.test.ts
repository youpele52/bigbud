import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { beforeEach, describe, expect, it } from "vitest";
import { normalizeCurrentPersistedComposerDraftStoreState } from "./migration.store.ts";
import { partializeComposerDraftStoreState, toHydratedThreadDraft } from "./persistence.store.ts";
import { useComposerDraftStore } from "./composer.store.ts";
import { resetComposerDraftStore } from "./composer.store.test.utils.ts";
import type { ComposerFileAttachment } from "./types.store.ts";

const threadId = ThreadId.make("thread-project-refs");
const projectReference = (id: string, projectId: string): ComposerFileAttachment => ({
  type: "file",
  id,
  name: `Project ${projectId}`,
  mimeType: "application/x-bigbud-project-reference",
  sizeBytes: 0,
  attachmentMode: "project-reference",
  filePath: "",
  file: null,
  projectId: ProjectId.make(projectId),
});
const workspacePath: ComposerFileAttachment = {
  type: "file",
  id: "path",
  name: "note.md",
  mimeType: "text/plain",
  sizeBytes: 0,
  entryKind: "file",
  attachmentMode: "path-reference",
  filePath: "/work/note.md",
  file: null,
  workspace: { hostId: "one", hostLabel: "SSH · one", destinationId: "catalog:one", kind: "path" },
};
const saved = () =>
  JSON.parse(JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())));
const files = () => useComposerDraftStore.getState().draftsByThreadId[threadId]?.files ?? [];

describe("composer project references", () => {
  beforeEach(() => resetComposerDraftStore());

  it("attaches each project once, keyed by project ID", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadId, [projectReference("a", "alpha"), projectReference("b", "alpha")]);
    store.addFile(threadId, projectReference("c", "alpha"));
    store.addFile(threadId, projectReference("d", "beta"));
    expect(files().map((file) => file.id)).toEqual(["a", "d"]);
  });

  it("removes a project chip by its attachment ID", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadId, [projectReference("a", "alpha"), projectReference("b", "beta")]);
    store.removeFile(threadId, "a");
    expect(files().map((file) => file.projectId)).toEqual(["beta"]);
    store.addFile(threadId, projectReference("c", "alpha"));
    expect(files().map((file) => file.id)).toEqual(["b", "c"]);
  });

  it("keeps project chips in memory but drops them from the persisted draft", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadId, "work in the dropped project");
    store.addFiles(threadId, [projectReference("a", "alpha"), workspacePath]);
    expect(files()).toHaveLength(2);
    const persisted = saved();
    expect(JSON.stringify(persisted)).not.toContain("project-reference");
    const draft =
      normalizeCurrentPersistedComposerDraftStoreState(persisted).draftsByThreadId[threadId];
    expect(draft?.prompt).toBe("work in the dropped project");
    expect(toHydratedThreadDraft(draft!).files).toEqual([workspacePath]);
  });

  it("decodes drafts with or without project fields and never rehydrates a project chip", () => {
    useComposerDraftStore.getState().setPrompt(threadId, "keep the prompt");
    const value = saved();
    value.draftsByThreadId[threadId].fileAttachments = [
      { ...projectReference("a", "alpha"), file: undefined },
      { ...workspacePath, projectId: "alpha" },
      workspacePath,
    ];
    const draft =
      normalizeCurrentPersistedComposerDraftStoreState(value).draftsByThreadId[threadId];
    expect(draft?.prompt).toBe("keep the prompt");
    expect(toHydratedThreadDraft(draft!).files).toEqual([workspacePath]);
  });
});
