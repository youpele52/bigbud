import type { OrchestrationMessage } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import {
  appendFileAttachmentsToProviderInput,
  selectProviderAttachments,
} from "./ProviderCommandReactorHandlers.attachments.ts";

type Attachments = NonNullable<OrchestrationMessage["attachments"]>;
const pathAttachment = (overrides: Record<string, unknown>) =>
  ({
    type: "path",
    id: "attachment-1",
    name: "Plan.md",
    mimeType: "text/plain",
    sizeBytes: 0,
    path: "/state/notes/plan.md",
    entryKind: "file",
    ...overrides,
  }) as Attachments[number];

describe("appendFileAttachmentsToProviderInput", () => {
  it("keeps plain path references unchanged", () => {
    expect(appendFileAttachmentsToProviderInput("Hi", [pathAttachment({})])).toBe(
      "Hi\n\n<attached_files>\n- Plan.md (file, path reference) -> /state/notes/plan.md\n</attached_files>",
    );
  });

  it("renders global note identity with the absolute path", () => {
    const attachment = pathAttachment({
      workspaceItem: { kind: "note", id: "note-1", projectId: null },
    });
    expect(appendFileAttachmentsToProviderInput("", [attachment])).toBe(
      "<attached_files>\n- Plan.md (note, id note-1, global) -> /state/notes/plan.md\n</attached_files>",
    );
  });

  it("renders project kanban card identity with the absolute path", () => {
    const attachment = pathAttachment({
      name: "Fix.md",
      path: "/state/kanban/fix.md",
      workspaceItem: { kind: "kanban-card", id: "card-1", projectId: "project-1" },
    });
    expect(appendFileAttachmentsToProviderInput("", [attachment])).toBe(
      "<attached_files>\n- Fix.md (kanban card, id card-1, project project-1) -> /state/kanban/fix.md\n</attached_files>",
    );
  });
});

describe("hydrated workspace items", () => {
  it("renders note identity with the source path for hydrated files", () => {
    const attachment = {
      type: "file",
      id: "attachment-1",
      name: "Plan.md",
      mimeType: "text/plain",
      sizeBytes: 6,
      sourcePath: "/state/notes/plan.md",
      entryKind: "file",
      workspaceItem: { kind: "note", id: "note-1", projectId: null },
    } as Attachments[number];
    expect(appendFileAttachmentsToProviderInput("", [attachment])).toBe(
      "<attached_files>\n- Plan.md (note, id note-1, global, attached) -> /state/notes/plan.md\n</attached_files>",
    );
  });
});

describe("thread and project references", () => {
  const references = [
    {
      type: "thread",
      id: "attachment-thread",
      name: "Thread",
      mimeType: "application/x-bigbud-thread-reference",
      sizeBytes: 0,
      threadId: "thread-1",
      title: "Thread",
    },
    {
      type: "project",
      id: "attachment-project",
      name: "Project",
      mimeType: "application/x-bigbud-project-reference",
      sizeBytes: 0,
      projectId: "project-1",
      title: "Project",
    },
  ] as Attachments;

  it("never lists references as attached files", () => {
    expect(appendFileAttachmentsToProviderInput("Hi", references)).toBe("Hi");
  });

  it("never delivers references as provider attachments", () => {
    for (const provider of ["codex", "claudeAgent", "opencodeV2"]) {
      expect(selectProviderAttachments(references, provider)).toEqual([]);
    }
  });
});
