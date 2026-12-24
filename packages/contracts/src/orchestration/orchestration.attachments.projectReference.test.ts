import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Schema } from "effect";

import { ChatAttachment, UploadChatAttachment } from "./orchestration.attachments";

const upload = {
  type: "project",
  name: "Harness Sync",
  mimeType: "application/x-bigbud-project-reference",
  sizeBytes: 0,
  projectId: "project-harness",
  title: "Harness Sync",
};

it("decodes a project reference upload with identity only", () => {
  const decoded = Schema.decodeUnknownSync(UploadChatAttachment)({
    ...upload,
    path: "/client/claimed/path",
    hostLabel: "client claimed host",
  });
  assert.deepEqual(decoded, upload);
});

it("round-trips a stored project reference", () => {
  const stored = { ...upload, id: "attachment-1" };
  const decoded = Schema.decodeUnknownSync(ChatAttachment)(stored);
  assert.deepEqual(decoded, stored);
  assert.deepEqual(Schema.encodeSync(ChatAttachment)(decoded), stored);
});

it("rejects a project reference without a project id or with another mime type", () => {
  const decode = Schema.decodeUnknownSync(UploadChatAttachment);
  assert.throws(() => decode({ ...upload, projectId: "" }));
  assert.throws(() => decode({ ...upload, mimeType: "application/x-bigbud-thread-reference" }));
});

it("keeps thread references decoding unchanged", () => {
  const decoded = Schema.decodeUnknownSync(ChatAttachment)({
    type: "thread",
    id: "attachment-2",
    threadId: "thread-1",
    title: "Thread",
  });
  assert.equal(decoded.type, "thread");
});
