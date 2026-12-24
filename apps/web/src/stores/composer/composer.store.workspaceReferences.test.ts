import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { beforeEach, expect, it } from "vitest";
import {
  buildOptimisticAttachments,
  buildTurnAttachments,
} from "../../components/chat/view/ChatView.sendTurn.helpers.ts";
import { normalizeCurrentPersistedComposerDraftStoreState } from "./migration.store.ts";
import { partializeComposerDraftStoreState, toHydratedThreadDraft } from "./persistence.store.ts";
import { useComposerDraftStore } from "./composer.store.ts";
import { resetComposerDraftStore } from "./composer.store.test.utils.ts";

const id = ThreadId.make("fixture");
const file = {
  type: "file" as const,
  id: "note",
  name: "note.md",
  filePath: "/work/note.md",
  mimeType: "text/plain",
  sizeBytes: 0,
  entryKind: "file" as const,
  attachmentMode: "path-reference" as const,
  file: null,
};
const saved = () =>
  JSON.parse(JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())));
beforeEach(() => resetComposerDraftStore());
it.each(["path", "project", "worktree"] as const)(
  "keeps both host identities on %s-only draft reload, optimistic rendering and send",
  async (kind) => {
    const entries = ["one", "two"].map((hostId) =>
      Object.assign({}, file, {
        id: hostId,
        entryKind: kind === "project" ? ("directory" as const) : file.entryKind,
        workspace: {
          hostId,
          hostLabel: `SSH · ${hostId}`,
          destinationId: `catalog:${hostId}`,
          kind,
        },
      }),
    );
    useComposerDraftStore.getState().addFiles(id, entries);
    const draft = normalizeCurrentPersistedComposerDraftStoreState(saved()).draftsByThreadId[id];
    expect(draft?.fileAttachments).toHaveLength(2);
    const { files } = toHydratedThreadDraft(draft!);
    expect(files).toEqual(entries);
    for (const attachments of [
      buildOptimisticAttachments([], files),
      await buildTurnAttachments([], files),
    ]) {
      expect(attachments).toMatchObject(
        entries.map((entry) => ({
          type: "path",
          workspace: entry.workspace,
          path: file.filePath,
          entryKind: entry.entryKind,
        })),
      );
      expect(JSON.stringify(attachments)).not.toContain("sourcePath");
    }
    useComposerDraftStore.getState().removeFile(id, "one");
    expect(
      normalizeCurrentPersistedComposerDraftStoreState(saved()).draftsByThreadId[id]
        ?.fileAttachments,
    ).toHaveLength(1);
  },
);
it("does not downgrade corrupt host metadata or promote upload mode", () => {
  useComposerDraftStore.getState().setPrompt(id, "read the attached file");
  const value = saved();
  value.draftsByThreadId[id].fileAttachments = [
    { ...file, workspace: { hostId: "one" } },
    {
      ...file,
      workspace: { hostId: "two", hostLabel: "remote", destinationId: "catalog:id", kind: "path" },
      attachmentMode: "upload",
    },
  ];
  expect(
    toHydratedThreadDraft(
      normalizeCurrentPersistedComposerDraftStoreState(value).draftsByThreadId[id]!,
    ).files,
  ).toEqual([]);
});
