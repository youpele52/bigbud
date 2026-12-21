import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ProviderSendTurnInput } from "@bigbud/contracts/orchestration/provider.ts";
import { expect, it, vi } from "vitest";

import { prepareManagedAttachmentContext } from "../../../attachments/providerAttachments.managed.ts";
import { prepareV2RemoteMedia } from "./Remote.media.ts";
import { prepareV2Media } from "./Runtime.media.ts";
import type { V2RemoteFiles } from "./Remote.files.ts";

const project = {
  type: "project",
  id: "attachment-project",
  name: "Project",
  mimeType: "application/x-bigbud-project-reference",
  sizeBytes: 0,
  projectId: "project-1",
  title: "Project",
} as const;
const input = {
  threadId: ThreadId.make("thread-references"),
  attachments: [project],
} as unknown as ProviderSendTurnInput;

it("rejects project references that reach OpenCode V2 media preparation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "v2-media-references-"));
  const readBytes = vi.fn();
  const remote = { root: "/remote/workspace", readBytes } as unknown as V2RemoteFiles;
  try {
    await expect(prepareV2Media(input, root, root)).rejects.toThrow(
      "V2 project attachments require canonical expansion.",
    );
    await expect(prepareV2RemoteMedia(input, remote, root)).rejects.toThrow(
      "V2 project references require canonical expansion.",
    );
    expect(readBytes).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("skips project references in managed provider attachment context", async () => {
  const context = await prepareManagedAttachmentContext("Prompt", [project], "/no/attachments");
  expect(context.text).toBe("Prompt");
  expect(context.attachments).toEqual([]);
});
