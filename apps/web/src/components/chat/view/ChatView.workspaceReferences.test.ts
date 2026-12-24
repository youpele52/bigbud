import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { UploadChatPathReferenceAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import * as Schema from "effect/Schema";
import { afterEach, expect, it } from "vitest";
import { prepareSeedMessages } from "~/lib/threadBranch";
import { useComposerDraftStore } from "~/stores/composer/composer.store";
import { resetComposerDraftStore } from "~/stores/composer/composer.store.test.utils";
import {
  partializeComposerDraftStoreState,
  toHydratedThreadDraft,
} from "~/stores/composer/persistence.store";
import type { ComposerFileAttachment } from "~/stores/composer/types.store";
import { buildOptimisticAttachments, buildTurnAttachments } from "./ChatView.sendTurn.helpers";
import { toResendAttachment } from "./ThreadRemoteTargetNotice.resend";

const path: ComposerFileAttachment = {
  type: "file",
  id: "local",
  name: "repo",
  mimeType: "inode/directory",
  sizeBytes: 0,
  filePath: "/work/repo",
  entryKind: "directory",
  attachmentMode: "path-reference",
  file: null,
};

function reference(hostId: string): ComposerFileAttachment {
  return {
    ...path,
    id: hostId,
    workspace: { hostId, hostLabel: hostId, kind: "worktree", destinationId: `dest-${hostId}` },
  };
}

afterEach(resetComposerDraftStore);

it("distinguishes identical paths on different hosts and restores workspace-only drafts", () => {
  const id = ThreadId.make("caller");
  const files = [reference("one"), reference("two")];
  useComposerDraftStore.getState().addFiles(id, [...files, { ...reference("one"), id: "dup" }]);
  const draft = partializeComposerDraftStoreState(useComposerDraftStore.getState())
    .draftsByThreadId[id];
  expect(toHydratedThreadDraft(draft!).files).toEqual(files);
});

it("round-trips scoped and legacy path references through queue/send, retry and branch replay", async () => {
  const files = [reference("one"), path];
  const optimistic = buildOptimisticAttachments([], files);
  const sent = (await buildTurnAttachments([], files)).map((item) =>
    Schema.decodeUnknownSync(UploadChatPathReferenceAttachment)(item),
  );
  expect(sent[0]).toMatchObject({ type: "path", workspace: files[0]!.workspace });
  expect(sent[1]).not.toHaveProperty("workspace");
  expect(optimistic.map(toResendAttachment)).toEqual(sent);
  const branch = prepareSeedMessages([
    {
      id: "m",
      role: "user",
      text: "inspect",
      streaming: false,
      createdAt: "2026-12-19T00:00:00Z",
      attachments: optimistic.filter((attachment) => attachment.type === "path"),
    },
  ]);
  expect(branch[0]?.attachments).toEqual(optimistic);
});
