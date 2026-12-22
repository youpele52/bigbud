import {
  RuntimeRequestId,
  type ProviderRuntimeEvent,
  type UserInputQuestion,
} from "@bigbud/contracts";
import type { ProviderSubagentEventBase } from "../../providerSubagents.ts";
import { formQuestions } from "./Adapter.forms.ts";
import { isRecord, normalizeString } from "../Pi/Adapter.utils.ts";

function question(value: unknown): UserInputQuestion | undefined {
  if (!isRecord(value) || !Array.isArray(value.options)) return;
  const id = normalizeString(value.id);
  const text = normalizeString(value.question);
  if (!id || !text) return;
  const options = [];
  for (const entry of value.options) {
    const label = normalizeString(isRecord(entry) ? entry.label : entry);
    if (!label) return;
    options.push({
      id: label,
      label,
      description: (isRecord(entry) && normalizeString(entry.description)) || label,
    });
  }
  return {
    id,
    header: normalizeString(value.header) ?? text,
    question: text,
    options,
    multiSelect: value.multi === true,
  };
}

export function mapDialog(
  frame: Record<string, unknown>,
  base: ProviderSubagentEventBase,
  toolName?: string,
): ProviderRuntimeEvent[] {
  const id = normalizeString(frame.id);
  if (!id || id !== frame.id || frame.secret) return [];
  if (frame.approval !== undefined && frame.approval !== false) {
    if (frame.approval !== true || frame.method !== "select") return [];
    if (frame.planFilePath !== undefined) {
      if (
        !normalizeString(frame.planFilePath) ||
        frame.toolCallId !== undefined ||
        !Array.isArray(frame.options) ||
        frame.options.length !== 2 ||
        frame.options[0] !== "Approve and execute" ||
        frame.options[1] !== "Refine plan"
      )
        return [];
    } else if (!normalizeString(frame.toolCallId)) return [];
  }
  const requestId = RuntimeRequestId.make(id);
  const title = normalizeString(frame.title) ?? "Input";
  const call = normalizeString(frame.toolCallId);
  // Plans and generic selects must retain native choices, never infer permission from a label.
  if (frame.method === "select" && frame.approval === true && call && !frame.planFilePath) {
    return [
      {
        ...base,
        requestId,
        type: "request.opened",
        payload: {
          requestType:
            toolName === "edit" || toolName === "write"
              ? "file_change_approval"
              : toolName === "read"
                ? "file_read_approval"
                : "command_execution_approval",
          detail: title,
          sessionApprovalAvailable: false,
          args: { toolUseId: call, toolName },
        },
      },
    ];
  }
  const questions: UserInputQuestion[] = [];
  if (frame.method === "form" && !frame.approval) {
    questions.push(...formQuestions(frame.html));
  } else if (frame.method === "ask" && Array.isArray(frame.questions)) {
    const seen = new Set<string>();
    for (const entry of frame.questions) {
      const parsed = question(entry);
      if (!parsed || seen.has(parsed.id)) return [];
      seen.add(parsed.id);
      questions.push(parsed);
    }
  } else if (
    frame.method === "select" ||
    frame.method === "confirm" ||
    frame.method === "input" ||
    frame.method === "editor"
  ) {
    const parsed = question({
      id: "answer",
      header: title,
      question: normalizeString(frame.message) ?? title,
      options:
        frame.method === "select" ? frame.options : frame.method === "confirm" ? ["Yes", "No"] : [],
      // Native select returns one value. A checkbox marker is display state, not a multi-answer protocol.
      multi: false,
    });
    if (!parsed || (frame.method === "select" && !parsed.options.length)) return [];
    questions.push(parsed);
  }
  return questions.length
    ? [{ ...base, requestId, type: "user-input.requested", payload: { questions } }]
    : [];
}
