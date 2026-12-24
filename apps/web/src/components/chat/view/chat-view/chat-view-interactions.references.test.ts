import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@bigbud/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BIGBUD_FILES_PANEL_DRAG_MIME } from "../../../files/filesPanel.dnd";
import { BIGBUD_PROJECT_CONTEXT_DRAG_MIME } from "../../../sidebar/projectPanel.dnd";
import { BIGBUD_THREAD_CONTEXT_DRAG_MIME } from "../../../sidebar/threadPanel.dnd";
import { toastManager } from "../../../ui/toast";
import {
  attachReferenceContextDrop,
  hasReferenceContextDragData,
  REFERENCE_LABEL_MAX_LENGTH,
  truncateReferenceLabel,
} from "./chat-view-interactions.references";

vi.mock("../../../ui/toast", () => ({ toastManager: { add: vi.fn() } }));

const toast = vi.mocked(toastManager.add);

function makeBase(files: Array<Record<string, unknown>> = []) {
  return {
    activeThreadId: "thread-current",
    activeThread: { projectId: "project-current" },
    activeProject: undefined,
    composerFilesRef: { current: files },
    composerImages: [],
    addComposerFile: vi.fn(),
  } as never as Parameters<typeof attachReferenceContextDrop>[0] & {
    addComposerFile: ReturnType<typeof vi.fn>;
  };
}

function drag(mime: string, payload: unknown) {
  return {
    types: [mime],
    getData: (type: string) => (type === mime ? JSON.stringify(payload) : ""),
  };
}

const projectDrag = (projectId: string, name = "Harness Sync") =>
  drag(BIGBUD_PROJECT_CONTEXT_DRAG_MIME, { projectId, name });

describe("reference context drops", () => {
  beforeEach(() => toast.mockClear());

  it("accepts thread and project drags only", () => {
    expect(hasReferenceContextDragData([BIGBUD_THREAD_CONTEXT_DRAG_MIME])).toBe(true);
    expect(hasReferenceContextDragData([BIGBUD_PROJECT_CONTEXT_DRAG_MIME])).toBe(true);
    expect(hasReferenceContextDragData([BIGBUD_FILES_PANEL_DRAG_MIME, "Files"])).toBe(false);
    const base = makeBase();
    expect(attachReferenceContextDrop(base, drag("Files", {}))).toBeNull();
    expect(base.addComposerFile).not.toHaveBeenCalled();
  });

  it("attaches a dropped project by identity", () => {
    const base = makeBase();
    expect(attachReferenceContextDrop(base, projectDrag("project-other"))).toBe(true);
    expect(base.addComposerFile).toHaveBeenCalledExactlyOnceWith({
      type: "file",
      id: expect.any(String),
      name: "Harness Sync",
      mimeType: "application/x-bigbud-project-reference",
      sizeBytes: 0,
      attachmentMode: "project-reference",
      filePath: "",
      file: null,
      projectId: "project-other",
    });
    expect(toast).not.toHaveBeenCalled();
  });

  it("tells the user the chat already works in its own project", () => {
    const base = makeBase();
    expect(attachReferenceContextDrop(base, projectDrag("project-current", "Atlas"))).toBe(false);
    expect(base.addComposerFile).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith({
      type: "info",
      title: "This chat already works in Atlas",
    });
  });

  it("focuses without adding a project that is already attached", () => {
    const base = makeBase([{ attachmentMode: "project-reference", projectId: "project-other" }]);
    expect(attachReferenceContextDrop(base, projectDrag("project-other"))).toBe(true);
    expect(base.addComposerFile).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("applies the attachment limit to projects and threads", () => {
    const full = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, () => ({}));
    const base = makeBase(full);
    expect(attachReferenceContextDrop(base, projectDrag("project-other"))).toBe(false);
    const threadDrop = drag(BIGBUD_THREAD_CONTEXT_DRAG_MIME, { threadId: "t2", title: "Other" });
    expect(attachReferenceContextDrop(base, threadDrop)).toBe(false);
    expect(base.addComposerFile).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(2);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("ignores malformed project payloads", () => {
    const base = makeBase();
    expect(attachReferenceContextDrop(base, drag(BIGBUD_PROJECT_CONTEXT_DRAG_MIME, {}))).toBe(
      false,
    );
    expect(base.addComposerFile).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("truncates long dropped project names and thread titles to the contract limit", () => {
    expect(REFERENCE_LABEL_MAX_LENGTH).toBe(255);
    expect(truncateReferenceLabel("Short")).toBe("Short");
    expect(truncateReferenceLabel("a".repeat(255))).toBe("a".repeat(255));
    expect(truncateReferenceLabel(`${"a".repeat(254)}\u{1f600}`)).toBe("a".repeat(254));
    expect(truncateReferenceLabel(`${"a".repeat(250)}     tail`)).toBe("a".repeat(250));
    const long = "p".repeat(300);
    const base = makeBase();
    expect(attachReferenceContextDrop(base, projectDrag("project-other", long))).toBe(true);
    const threadDrop = drag(BIGBUD_THREAD_CONTEXT_DRAG_MIME, { threadId: "t2", title: long });
    expect(attachReferenceContextDrop(base, threadDrop)).toBe(true);
    expect(base.addComposerFile).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ name: "p".repeat(255), projectId: "project-other" }),
    );
    expect(base.addComposerFile).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ name: "p".repeat(255), threadTitle: "p".repeat(255) }),
    );
  });

  it("keeps the thread drop behavior", () => {
    const base = makeBase();
    const self = drag(BIGBUD_THREAD_CONTEXT_DRAG_MIME, { threadId: "thread-current", title: "Me" });
    expect(attachReferenceContextDrop(base, self)).toBe(false);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    const other = drag(BIGBUD_THREAD_CONTEXT_DRAG_MIME, { threadId: "t2", title: "Other" });
    expect(attachReferenceContextDrop(base, other)).toBe(true);
    expect(base.addComposerFile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        attachmentMode: "thread-reference",
        threadId: "t2",
        threadTitle: "Other",
        watchForCompletion: true,
      }),
    );
  });
});
