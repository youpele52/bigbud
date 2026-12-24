import type { ChatAttachment } from "@bigbud/contracts/orchestration/orchestration.attachments.ts";
import { describe, expect, it } from "vitest";

import { buildCopilotThreadTitlePrompt } from "./Layers/ProviderNativeThreadTitleGeneration.copilotPrompt.ts";
import { prepareMessageSource } from "./Prompts.messageSource.ts";

const attachments: ReadonlyArray<ChatAttachment> = [
  {
    type: "thread",
    id: "attachment-thread",
    name: "Secret thread",
    mimeType: "application/x-bigbud-thread-reference",
    sizeBytes: 0,
    threadId: "thread-1",
    title: "Secret thread",
  },
  {
    type: "project",
    id: "attachment-project",
    name: "Secret project",
    mimeType: "application/x-bigbud-project-reference",
    sizeBytes: 0,
    projectId: "project-1",
    title: "Secret project",
  },
  {
    type: "image",
    id: "attachment-image",
    name: "screen.png",
    mimeType: "image/png",
    sizeBytes: 4,
  },
];

describe("title prompt attachment metadata", () => {
  it("lists files but never thread or project references", () => {
    const source = prepareMessageSource({ message: "Fix it", attachments });
    expect(source.attachmentMetadata).toBe("- screen.png (image/png, 4 bytes)");
    const prompt = buildCopilotThreadTitlePrompt({ message: "Fix it", attachments });
    expect(prompt).toContain("- screen.png (image/png, 4 bytes)");
    expect(prompt).not.toContain("Secret");
  });
});
