import { ProjectId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { BIGBUD_THREAD_CONTEXT_DRAG_MIME, REFERENCE_ID_MAX_LENGTH } from "./threadPanel.dnd";
import {
  BIGBUD_PROJECT_CONTEXT_DRAG_MIME,
  parseProjectContextDragPayload,
  serializeProjectContextDragPayload,
} from "./projectPanel.dnd";

describe("projectPanel.dnd", () => {
  it("serializes and parses a project context payload", () => {
    const payload = { projectId: ProjectId.make("project-abc"), name: "Harness Sync" };
    const serialized = serializeProjectContextDragPayload(payload);
    expect(parseProjectContextDragPayload(serialized)).toEqual(payload);
  });

  it("carries identity only, dropping any extra fields", () => {
    expect(
      parseProjectContextDragPayload(
        JSON.stringify({ projectId: "project-abc", name: "Harness Sync", path: "/etc" }),
      ),
    ).toEqual({ projectId: "project-abc", name: "Harness Sync" });
  });

  it("returns null for invalid payloads", () => {
    expect(parseProjectContextDragPayload("")).toBeNull();
    expect(parseProjectContextDragPayload("not-json")).toBeNull();
    expect(parseProjectContextDragPayload("null")).toBeNull();
    expect(parseProjectContextDragPayload(JSON.stringify({ projectId: "", name: "" }))).toBeNull();
    expect(parseProjectContextDragPayload(JSON.stringify({ projectId: "x" }))).toBeNull();
    expect(parseProjectContextDragPayload(JSON.stringify({ name: "x" }))).toBeNull();
    expect(
      parseProjectContextDragPayload(JSON.stringify({ projectId: 1, name: "Harness Sync" })),
    ).toBeNull();
  });

  it("accepts a project id up to the contract limit and rejects a longer one", () => {
    const atLimit = "p".repeat(REFERENCE_ID_MAX_LENGTH);
    expect(
      parseProjectContextDragPayload(JSON.stringify({ projectId: atLimit, name: "Harness Sync" })),
    ).toEqual({ projectId: atLimit, name: "Harness Sync" });
    expect(
      parseProjectContextDragPayload(
        JSON.stringify({ projectId: `${atLimit}p`, name: "Harness Sync" }),
      ),
    ).toBeNull();
  });

  it("exposes a stable MIME type distinct from thread drags", () => {
    expect(BIGBUD_PROJECT_CONTEXT_DRAG_MIME).toBe("application/x-bigbud-project-context");
    expect(BIGBUD_PROJECT_CONTEXT_DRAG_MIME).not.toBe(BIGBUD_THREAD_CONTEXT_DRAG_MIME);
  });
});
