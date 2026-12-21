import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { UploadChatAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import type { ComposerFileAttachment } from "../../../stores/composer";
import { buildOptimisticAttachments, buildTurnAttachments } from "./ChatView.sendTurn.helpers";

const projectId = ProjectId.make("project-harness");
const projectReference: ComposerFileAttachment = {
  type: "file",
  id: "attachment-project",
  name: "Harness Sync",
  mimeType: "application/x-bigbud-project-reference",
  sizeBytes: 0,
  attachmentMode: "project-reference",
  filePath: "",
  file: null,
  projectId,
};
const expected = {
  type: "project",
  name: "Harness Sync",
  mimeType: "application/x-bigbud-project-reference",
  sizeBytes: 0,
  projectId,
  title: "Harness Sync",
};

describe("project reference send mapping", () => {
  it("sends a project by identity only, as a valid upload attachment", async () => {
    const [attachment] = await buildTurnAttachments([], [projectReference]);
    expect(attachment).toEqual(expected);
    expect(Schema.decodeUnknownSync(UploadChatAttachment)(attachment)).toEqual(expected);
  });

  it("renders the optimistic message with the project chip", () => {
    expect(buildOptimisticAttachments([], [projectReference])).toEqual([
      { id: "attachment-project", ...expected },
    ]);
  });
});
