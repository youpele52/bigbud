/**
 * Antigravity's own questions (`ask_question`) arrive as `elicitation/create` form requests
 * (qualification G6 and its follow-up): one property `qN` per question, single choice as
 * `type: "string"` + `oneOf: [{const: "1", title}]` with 1-based string indices, multi choice as
 * `type: "array"` + `items.anyOf`, and an optional free-text `qN_other`. The reply is
 * `{action: "accept", content: {qN: "<index>"}}` or `{action: "cancel"}`.
 *
 * Adapted from upstream t3code `acp/AntigravityProtocol.ts` (`extractAntigravityElicitationForm`).
 * Questions are never answered automatically, in any access mode.
 *
 * @module AntigravityProtocol.questions
 */
import type { ProviderUserInputAnswers } from "@bigbud/contracts";
import type { UserInputQuestion } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";

export { ANTIGRAVITY_ELICITATION_METHOD } from "./AntigravityAcpSupport.ts";

const QUESTION_ID = /^q(\d+)$/;
const MAX_QUESTIONS = 32;
const TEXT_LIMIT = 8_000;
const LABEL_LIMIT = 512;

export type AntigravityElicitationResponse =
  | { readonly action: "accept"; readonly content: Record<string, string | ReadonlyArray<string>> }
  | { readonly action: "cancel" };

export const ANTIGRAVITY_ELICITATION_CANCEL: AntigravityElicitationResponse = { action: "cancel" };

interface QuestionEntry {
  readonly id: string;
  readonly multi: boolean;
  readonly hasOther: boolean;
  readonly required: boolean;
  /** Option const by id and by (unique) label. */
  readonly byLabel: ReadonlyMap<string, string>;
  readonly consts: ReadonlySet<string>;
}

export interface AntigravityQuestionForm {
  /** The `ask_question` tool call this form belongs to, when agy names it. */
  readonly toolCallId: string | undefined;
  readonly questions: ReadonlyArray<UserInputQuestion>;
  readonly entries: ReadonlyArray<QuestionEntry>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, limit: number): string | undefined => {
  if (typeof value !== "string" || value.trim().length === 0) return undefined;
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit - 3)}...`;
};

function choices(property: Record<string, unknown>): ReadonlyArray<Record<string, unknown>> {
  const list =
    property.type === "string"
      ? property.oneOf
      : property.type === "array" && isRecord(property.items)
        ? property.items.anyOf
        : undefined;
  return Array.isArray(list)
    ? list.filter(isRecord).filter((c) => typeof c.const === "string")
    : [];
}

/** Maps an `ask_question` form to bigbud questions; undefined for any other request shape. */
export function parseAntigravityElicitation(params: unknown): AntigravityQuestionForm | undefined {
  if (!isRecord(params) || (params.mode !== undefined && params.mode !== "form")) return undefined;
  const schema = isRecord(params.requestedSchema) ? params.requestedSchema : undefined;
  const properties = schema && isRecord(schema.properties) ? schema.properties : undefined;
  if (!properties) return undefined;
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const ids = Object.keys(properties)
    .filter((id) => QUESTION_ID.test(id))
    .toSorted((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
    .slice(0, MAX_QUESTIONS);
  const questions: Array<UserInputQuestion> = [];
  const entries: Array<QuestionEntry> = [];
  for (const [index, id] of ids.entries()) {
    const property = properties[id];
    if (!isRecord(property)) return undefined;
    const options = choices(property);
    if (options.length === 0) return undefined;
    const hasOther = isRecord(properties[`${id}_other`]);
    const multi = property.type === "array";
    const labelCounts = new Map<string, number>();
    const labels = options.map((option) => {
      const label = text(option.title, LABEL_LIMIT) ?? String(option.const);
      labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
      return label;
    });
    const byLabel = new Map<string, string>();
    const consts = new Set<string>();
    const questionOptions = options.map((option, optionIndex) => {
      const value = String(option.const);
      const base = labels[optionIndex]!;
      const label = (labelCounts.get(base) ?? 0) > 1 ? `${base} (${value})` : base;
      byLabel.set(label, value);
      consts.add(value);
      return {
        id: value,
        label,
        description: text(option.description, LABEL_LIMIT) ?? label,
      };
    });
    const isRequired = required.has(id);
    questions.push({
      id,
      header: `Question ${index + 1}`,
      question:
        text(property.title, TEXT_LIMIT) ??
        text(property.description, TEXT_LIMIT) ??
        text(params.message, TEXT_LIMIT) ??
        "Choose an option.",
      options: questionOptions,
      multiSelect: multi,
      field: {
        type: multi ? "multiselect" : "string",
        required: isRequired,
        allowCustom: hasOther,
      },
    });
    entries.push({ id, multi, hasOther, required: isRequired, byLabel, consts });
  }
  if (questions.length === 0) return undefined;
  const toolCallId = typeof params.toolCallId === "string" ? params.toolCallId : undefined;
  return { toolCallId, questions, entries };
}

function resolveChoice(entry: QuestionEntry, value: string): string | undefined {
  return entry.consts.has(value) ? value : entry.byLabel.get(value);
}

/**
 * Converts bigbud answers (option ids, labels, or typed text) to the form reply. No answers at
 * all, or a required question left unanswered, is `cancel`.
 */
export function antigravityElicitationResponse(
  form: AntigravityQuestionForm,
  answers: ProviderUserInputAnswers,
): AntigravityElicitationResponse {
  if (Object.keys(answers).length === 0) return ANTIGRAVITY_ELICITATION_CANCEL;
  const content: Record<string, string | ReadonlyArray<string>> = {};
  for (const entry of form.entries) {
    const raw = answers[entry.id];
    const values = (Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw])
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const picked: Array<string> = [];
    const typed: Array<string> = [];
    for (const value of values) {
      const choice = resolveChoice(entry, value);
      if (choice !== undefined) {
        if (!picked.includes(choice)) picked.push(choice);
      } else {
        typed.push(value);
      }
    }
    if (entry.multi) {
      if (picked.length > 0) content[entry.id] = picked;
    } else if (picked[0] !== undefined) {
      content[entry.id] = picked[0];
    }
    if (typed.length > 0) {
      if (!entry.hasOther) return ANTIGRAVITY_ELICITATION_CANCEL;
      content[`${entry.id}_other`] = typed.join("\n");
    }
    if (
      entry.required &&
      content[entry.id] === undefined &&
      content[`${entry.id}_other`] === undefined
    ) {
      return ANTIGRAVITY_ELICITATION_CANCEL;
    }
  }
  return Object.keys(content).length === 0
    ? ANTIGRAVITY_ELICITATION_CANCEL
    : { action: "accept", content };
}
