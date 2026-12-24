import { describe, expect, it } from "vitest";

import {
  BIGBUD_THREAD_CONTEXT_DRAG_MIME,
  parseThreadContextDragPayload,
  REFERENCE_ID_MAX_LENGTH,
  serializeThreadContextDragPayload,
} from "./threadPanel.dnd";

describe("threadPanel.dnd", () => {
  it("serializes and parses a thread context payload", () => {
    const payload = {
      threadId: "thread-abc" as import("@bigbud/contracts").ThreadId,
      title: "Foo",
    };
    const serialized = serializeThreadContextDragPayload(payload);
    expect(parseThreadContextDragPayload(serialized)).toEqual(payload);
  });

  it("returns null for invalid payloads", () => {
    expect(parseThreadContextDragPayload("")).toBeNull();
    expect(parseThreadContextDragPayload("not-json")).toBeNull();
    expect(parseThreadContextDragPayload(JSON.stringify({ threadId: "", title: "" }))).toBeNull();
    expect(parseThreadContextDragPayload(JSON.stringify({ threadId: "x" }))).toBeNull();
    expect(parseThreadContextDragPayload(JSON.stringify({ title: "x" }))).toBeNull();
  });

  it("accepts a thread id up to the contract limit and rejects a longer one", () => {
    expect(REFERENCE_ID_MAX_LENGTH).toBe(255);
    const atLimit = "t".repeat(REFERENCE_ID_MAX_LENGTH);
    expect(
      parseThreadContextDragPayload(JSON.stringify({ threadId: atLimit, title: "Foo" })),
    ).toEqual({ threadId: atLimit, title: "Foo" });
    expect(
      parseThreadContextDragPayload(JSON.stringify({ threadId: `${atLimit}t`, title: "Foo" })),
    ).toBeNull();
    expect(parseThreadContextDragPayload(JSON.stringify({ threadId: 1, title: "Foo" }))).toBeNull();
  });

  it("exposes a stable MIME type", () => {
    expect(BIGBUD_THREAD_CONTEXT_DRAG_MIME).toBe("application/x-bigbud-thread-context");
  });
});
