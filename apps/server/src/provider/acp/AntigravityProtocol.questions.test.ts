import { describe, expect, it } from "vitest";

import {
  antigravityElicitationResponse,
  parseAntigravityElicitation,
} from "./AntigravityProtocol.questions.ts";

/** The `elicitation/create` params agy 1.6.1 sent (qualification follow-up). */
const ASK = {
  mode: "form",
  message: "The agent has a question.",
  toolCallId: "call_42",
  requestedSchema: {
    type: "object",
    properties: {
      q1: {
        type: "string",
        title: "Proceed?",
        oneOf: [
          { const: "1", title: "yes" },
          { const: "2", title: "no" },
        ],
      },
      q1_other: { type: "string", title: "Other" },
    },
    required: ["q1"],
  },
};

describe("parseAntigravityElicitation (G6)", () => {
  it("turns ask_question into a single-choice question with 1-based option ids", () => {
    const form = parseAntigravityElicitation(ASK);
    expect(form?.toolCallId).toBe("call_42");
    expect(form?.questions).toEqual([
      {
        id: "q1",
        header: "Question 1",
        question: "Proceed?",
        multiSelect: false,
        field: { type: "string", required: true, allowCustom: true },
        options: [
          { id: "1", label: "yes", description: "yes" },
          { id: "2", label: "no", description: "no" },
        ],
      },
    ]);
  });

  it("orders q2 before q10 and handles multi-select", () => {
    const form = parseAntigravityElicitation({
      mode: "form",
      requestedSchema: {
        properties: {
          q10: { type: "string", title: "Ten", oneOf: [{ const: "1", title: "a" }] },
          q2: {
            type: "array",
            title: "Two",
            items: {
              anyOf: [
                { const: "1", title: "x" },
                { const: "2", title: "y" },
              ],
            },
          },
        },
      },
    });
    expect(form?.questions.map((question) => [question.id, question.multiSelect])).toEqual([
      ["q2", true],
      ["q10", false],
    ]);
    expect(form && antigravityElicitationResponse(form, { q2: ["y", "1"], q10: "a" })).toEqual({
      action: "accept",
      content: { q2: ["2", "1"], q10: "1" },
    });
  });

  it("ignores URL mode and unrelated schemas", () => {
    expect(parseAntigravityElicitation({ ...ASK, mode: "url" })).toBeUndefined();
    expect(
      parseAntigravityElicitation({ mode: "form", requestedSchema: { properties: { name: {} } } }),
    ).toBeUndefined();
  });
});

describe("antigravityElicitationResponse", () => {
  const form = parseAntigravityElicitation(ASK)!;

  it("replies with the 1-based index, by id or label", () => {
    expect(antigravityElicitationResponse(form, { q1: "1" })).toEqual({
      action: "accept",
      content: { q1: "1" },
    });
    expect(antigravityElicitationResponse(form, { q1: "no" })).toEqual({
      action: "accept",
      content: { q1: "2" },
    });
  });

  it("sends typed text to qN_other", () => {
    expect(antigravityElicitationResponse(form, { q1: "maybe later" })).toEqual({
      action: "accept",
      content: { q1_other: "maybe later" },
    });
  });

  it("cancels when dismissed or a required answer is missing", () => {
    expect(antigravityElicitationResponse(form, {})).toEqual({ action: "cancel" });
    expect(antigravityElicitationResponse(form, { q1: "" })).toEqual({ action: "cancel" });
  });
});
