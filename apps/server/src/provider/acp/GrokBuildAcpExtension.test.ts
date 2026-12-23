import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  buildGrokAskUserQuestionResponse,
  extractGrokAskQuestions,
  GrokAskUserQuestionRequest,
} from "./GrokBuildAcpExtension.ts";

/** The request agent-host 2.0.25 sent in the live qualification run. */
const liveRequest = Schema.decodeUnknownSync(GrokAskUserQuestionRequest)({
  sessionId: "489ed8b1-f3f8-4149-8bf8-453cbb27e3b0",
  toolCallId: "call-1357aa7b-2\nfc_0b0d9a40_0",
  questions: [
    {
      question: "Which letter?",
      options: [
        { label: "A", description: "", id: "A" },
        { label: "B", description: "", id: "B" },
      ],
      multiSelect: false,
      id: "letter",
    },
  ],
  mode: "default",
});

describe("extractGrokAskQuestions", () => {
  it("maps the live request to bigbud questions", () => {
    expect(extractGrokAskQuestions(liveRequest)).toEqual([
      {
        id: "letter",
        header: "Question",
        question: "Which letter?",
        multiSelect: false,
        options: [
          { id: "A", label: "A", description: "A" },
          { id: "B", label: "B", description: "B" },
        ],
      },
    ]);
  });

  it("gives a question without an id a positional one and drops blank questions", () => {
    const request = Schema.decodeUnknownSync(GrokAskUserQuestionRequest)({
      questions: [
        { question: "  ", options: [] },
        {
          question: "Pick",
          options: [{ label: " x ", description: "the x" }, { label: "  " }],
          multiSelect: true,
        },
      ],
    });
    expect(extractGrokAskQuestions(request)).toEqual([
      {
        id: "question-2",
        header: "Question",
        question: "Pick",
        multiSelect: true,
        options: [{ label: "x", description: "the x" }],
      },
    ]);
  });
});

describe("buildGrokAskUserQuestionResponse", () => {
  it("keys answers by question text with the option label", () => {
    expect(
      buildGrokAskUserQuestionResponse({
        request: liveRequest,
        resolution: { outcome: "answered", answers: { letter: "B" } },
      }),
    ).toEqual({ outcome: "accepted", answers: { "Which letter?": "B" } });
  });

  it("maps option ids back to labels and keeps lists for multi-select", () => {
    const request = Schema.decodeUnknownSync(GrokAskUserQuestionRequest)({
      questions: [
        {
          id: "langs",
          question: "Which languages?",
          multiSelect: true,
          options: [
            { id: "ts", label: "TypeScript" },
            { id: "rs", label: "Rust" },
          ],
        },
      ],
    });
    expect(
      buildGrokAskUserQuestionResponse({
        request,
        // bigbud's picker joins a plain multi-select into one string of option ids.
        resolution: { outcome: "answered", answers: { langs: "ts, rs" } },
      }),
    ).toEqual({ outcome: "accepted", answers: { "Which languages?": ["TypeScript", "Rust"] } });
    expect(
      buildGrokAskUserQuestionResponse({
        request,
        resolution: { outcome: "answered", answers: { langs: ["ts", "Rust", "ts"] } },
      }),
    ).toEqual({ outcome: "accepted", answers: { "Which languages?": ["TypeScript", "Rust"] } });
  });

  it("answers a single choice made by option id with its label", () => {
    expect(
      buildGrokAskUserQuestionResponse({
        request: liveRequest,
        resolution: { outcome: "answered", answers: { letter: "A" } },
      }),
    ).toEqual({ outcome: "accepted", answers: { "Which letter?": "A" } });
  });

  it("keeps questions with colliding ids apart", () => {
    const request = Schema.decodeUnknownSync(GrokAskUserQuestionRequest)({
      questions: [
        { id: "q", question: "First?", options: [{ id: "1", label: "One" }] },
        { id: "q", question: "Second?", options: [{ id: "2", label: "Two" }] },
        { id: "question-3", question: "Third?", options: [] },
        { question: "Fourth?", options: [] },
      ],
    });
    const ids = extractGrokAskQuestions(request).map((question) => question.id);
    expect(ids).toEqual(["q", "q#2", "question-3", "question-4"]);
    expect(
      buildGrokAskUserQuestionResponse({
        request,
        resolution: { outcome: "answered", answers: { q: "1", "q#2": "2", "question-4": "x" } },
      }),
    ).toEqual({
      outcome: "accepted",
      answers: { "First?": "One", "Second?": "Two", "Fourth?": "x" },
    });
  });

  it("passes typed text through and leaves unanswered questions out", () => {
    expect(
      buildGrokAskUserQuestionResponse({
        request: liveRequest,
        resolution: { outcome: "answered", answers: { other: "ignored" } },
      }),
    ).toEqual({ outcome: "accepted", answers: {} });
    expect(
      buildGrokAskUserQuestionResponse({
        request: liveRequest,
        resolution: { outcome: "answered", answers: { letter: "C, actually" } },
      }),
    ).toEqual({ outcome: "accepted", answers: { "Which letter?": "C, actually" } });
  });

  it("answers a cancelled request with the cancelled outcome", () => {
    expect(
      buildGrokAskUserQuestionResponse({
        request: liveRequest,
        resolution: { outcome: "cancelled" },
      }),
    ).toEqual({ outcome: "cancelled" });
  });
});
