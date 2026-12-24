import { ThreadId, TurnId } from "@bigbud/contracts";
import { describe, expect, it, vi } from "vitest";
import { createDialogs } from "./Adapter.dialogs.ts";
import { createOhMyPiEventMapper } from "./Adapter.events.ts";
import { formQuestions, formResponse } from "./Adapter.forms.ts";

function dialog(html: string, extra = {}) {
  const mapper = createOhMyPiEventMapper({
    threadId: ThreadId.make("omp-form"),
    sessionId: "s",
    sessionEpoch: 1,
  });
  const send = vi.fn();
  const publish = vi.fn();
  const dialogs = createDialogs(send, publish, vi.fn());
  const frame = { type: "extension_ui_request", id: "f1", method: "form", html, ...extra };
  dialogs.open(frame, mapper.map(frame, TurnId.make("t1")));
  return {
    send,
    publish,
    resolve: (answers: Record<string, unknown>) => dialogs.resolve("f1", undefined, answers),
  };
}

describe("oh-my-pi inert form translation", () => {
  it("round-trips the native ask form as a shared user input question", () => {
    const { send, publish, resolve } = dialog(
      '<form><label>Name &amp; role<input name="name" required></label></form>',
    );
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "user-input.requested",
        payload: { questions: [expect.objectContaining({ id: "name", question: "Name & role" })] },
      }),
    );
    expect(() => resolve({})).toThrow(/required/);
    expect(send).not.toHaveBeenCalled();
    resolve({ name: "Developer", other: "ignored" });
    expect(send).toHaveBeenCalledWith({
      type: "extension_ui_response",
      id: "f1",
      data: { name: "Developer" },
    });
    expect(() => resolve({ name: "again" })).toThrow(/Stale/);
  });
  it("keeps labels distinct from values, validates choices, and returns typed fields", () => {
    const fields = formQuestions(`<form><fieldset><legend>Where?</legend>
      <label><input type="radio" name="target" value="local" checked> My Mac</label>
      <label><input type="radio" name="target" value="remote"> Server</label></fieldset>
      <label for="n">Workers</label><input type="number" id="n" name="count" min="1" max="3" required>
      <label>Features<select name="features" multiple><option value="a">A</option><option value="b">B</option></select></label>
      <label>Notes<textarea name="notes"></textarea></label></form>`);
    expect(fields.map((f) => f.question)).toEqual(["Where?", "Workers", "Features", "Notes"]);
    expect(fields[0]?.options[0]).toMatchObject({ id: "local", label: "My Mac" });
    expect(() => formResponse(fields, { target: "invalid", count: 2 })).toThrow();
    expect(() => formResponse(fields, { count: 4 })).toThrow();
    expect(
      formResponse(fields, {
        target: "remote",
        count: "2",
        features: ["a", "b", "a"],
        notes: "ok",
      }),
    ).toEqual({ data: { target: "remote", count: 2, features: ["a", "b"], notes: "ok" } });
  });
  it("returns one checkbox as a scalar and a group as an array", () => {
    const fields = formQuestions(
      '<form><label><input type="checkbox" name="yes">Yes</label><label><input type="checkbox" name="group" value="a">A</label><label><input type="checkbox" name="group" value="b">B</label></form>',
    );
    expect(formResponse(fields, { yes: "on", group: ["b"] })).toEqual({
      data: { yes: "on", group: ["b"] },
    });
  });
  it.each([
    "<script>alert(1)</script>",
    '<img src="https://example.invalid">',
    '<input type="hidden" name="hidden">',
    '<input type="password" name="password">',
    '<input type="file" name="file">',
    '<input name="__proto__">',
    '<input name="a" onclick="alert(1)">',
    '<input name="x" disabled>',
    '<input name="a" pattern=".*">',
    '<input name="foo"><input name="foo">',
    '<input name="x">'.repeat(3000),
  ])("cancels the entire unsupported form %#", (control) => {
    const { send, publish } = dialog(`<form><input name="first">${control}</form>`);
    expect(publish).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith({ type: "extension_ui_response", id: "f1", cancelled: true });
  });
  it.each([{ secret: true }, { approval: true }])(
    "does not reinterpret protected dialogs as questions %#",
    (extra) => {
      const { send, publish } = dialog('<form><input name="safe"></form>', extra);
      expect(publish).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledWith({
        type: "extension_ui_response",
        id: "f1",
        cancelled: true,
      });
    },
  );
});
