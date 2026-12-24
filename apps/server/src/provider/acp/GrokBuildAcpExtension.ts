/**
 * Grok Build 2.x (`grok agent stdio`) asks the user through its own `_x.ai/ask_user_question`
 * request instead of Cursor's `cursor/ask_question`. Shapes verified live against agent-host
 * 2.0.25 (docs/validation/2026-12-23-grok-build-acp-qualification.md):
 *
 * - request: `{ sessionId, toolCallId, questions: [{ id, question, multiSelect,
 *   options: [{ id, label, description }] }], mode }`;
 * - reply: internally tagged on `outcome` (`accepted`, `chat_about_this`, `skip_interview`,
 *   `cancelled`); `accepted` needs `answers`, a map keyed by the question text whose values
 *   are an option label or a list of labels. A key that names no question reads as declined.
 *
 * `cancelled` carrying no other field is inferred from the binary (only `accepted` and
 * `chat_about_this` are struct variants), not from a live reply.
 *
 * @module GrokBuildAcpExtension
 */
import type { UserInputQuestion } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import { Schema } from "effect";

export const GROK_ASK_USER_QUESTION_METHOD = "_x.ai/ask_user_question";

const GrokAskQuestionOption = Schema.Struct({
  id: Schema.optional(Schema.String),
  label: Schema.String,
  description: Schema.optional(Schema.String),
});

const GrokAskQuestion = Schema.Struct({
  id: Schema.optional(Schema.String),
  question: Schema.String,
  options: Schema.Array(GrokAskQuestionOption),
  multiSelect: Schema.optional(Schema.Boolean),
});

export const GrokAskUserQuestionRequest = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  toolCallId: Schema.optional(Schema.String),
  questions: Schema.Array(GrokAskQuestion),
  mode: Schema.optional(Schema.String),
});
export type GrokAskUserQuestionRequest = typeof GrokAskUserQuestionRequest.Type;

export type GrokAskUserQuestionResponse =
  | {
      readonly outcome: "accepted";
      readonly answers: Readonly<Record<string, string | ReadonlyArray<string>>>;
    }
  | { readonly outcome: "cancelled" };

type GrokAskQuestion = GrokAskUserQuestionRequest["questions"][number];

interface PreparedQuestion {
  /** bigbud's id: unique and non-empty, as the user-input contract requires. */
  readonly id: string;
  readonly source: GrokAskQuestion;
}

/**
 * Pairs each answerable question with a unique bigbud id: Grok's own id, else its position,
 * with a `#n` suffix on repeats so two questions never share an answer. Blank questions are
 * dropped (bigbud cannot show them).
 */
function prepareQuestions(params: GrokAskUserQuestionRequest): ReadonlyArray<PreparedQuestion> {
  const used = new Set<string>();
  return params.questions.flatMap((source, index) => {
    if (!source.question.trim()) return [];
    const base = source.id?.trim() || `question-${index + 1}`;
    let id = base;
    for (let n = 2; used.has(id); n += 1) id = `${base}#${n}`;
    used.add(id);
    return [{ id, source }];
  });
}

export function extractGrokAskQuestions(
  params: GrokAskUserQuestionRequest,
): ReadonlyArray<UserInputQuestion> {
  return prepareQuestions(params).map(({ id, source }) => ({
    id,
    header: "Question",
    question: source.question.trim(),
    multiSelect: source.multiSelect === true,
    options: source.options.flatMap((option) => {
      const label = option.label.trim();
      if (!label) return [];
      return [
        {
          ...(option.id?.trim() ? { id: option.id.trim() } : {}),
          label,
          description: option.description?.trim() || label,
        },
      ];
    }),
  }));
}

function answerValues(value: unknown): ReadonlyArray<string> {
  if (typeof value === "string") return value.length > 0 ? [value] : [];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

/** Grok matches answers by its raw option label; bigbud answers with an option id or label. */
function optionLabel(question: GrokAskQuestion, value: string): string | undefined {
  const wanted = value.trim();
  return (
    question.options.find((option) => option.id?.trim() === wanted) ??
    question.options.find((option) => option.label.trim() === wanted)
  )?.label;
}

/**
 * The labels for one answer value. bigbud's picker sends a plain multi-select as one
 * comma-joined string (`packages/shared/src/pendingUserInput.ts`), so it is split when every
 * part names an option. Anything else is the user's own text and passes through.
 */
function answerLabels(question: GrokAskQuestion, value: string): ReadonlyArray<string> {
  const whole = optionLabel(question, value);
  if (whole !== undefined) return [whole];
  if (question.multiSelect === true) {
    const parts = value.split(", ").map((part) => optionLabel(question, part));
    if (parts.every((label): label is string => label !== undefined)) return parts;
  }
  return [value];
}

/**
 * Converts provider-neutral answers (keyed by bigbud question id) to Grok's reply. Unanswered
 * questions are left out, which Grok reads as declined; so is an empty `answers` map.
 */
export function buildGrokAskUserQuestionResponse(input: {
  readonly request: GrokAskUserQuestionRequest;
  readonly resolution:
    | { readonly outcome: "answered"; readonly answers: Readonly<Record<string, unknown>> }
    | { readonly outcome: "cancelled" };
}): GrokAskUserQuestionResponse {
  if (input.resolution.outcome === "cancelled") return { outcome: "cancelled" };
  const answers: Record<string, string | ReadonlyArray<string>> = {};
  const { answers: given } = input.resolution;
  for (const { id, source } of prepareQuestions(input.request)) {
    const labels = [
      ...new Set(answerValues(given[id]).flatMap((value) => answerLabels(source, value))),
    ];
    if (labels.length === 0) continue;
    // Grok keys answers by question text, so a repeated text keeps its first answer.
    if (Object.hasOwn(answers, source.question)) continue;
    answers[source.question] = source.multiSelect === true ? labels : labels[0]!;
  }
  return { outcome: "accepted", answers };
}

/** The reply for a request with nothing bigbud can show: Grok reads it as declined. */
export function grokAskUserQuestionDeclinedResponse(): GrokAskUserQuestionResponse {
  return { outcome: "accepted", answers: {} };
}
