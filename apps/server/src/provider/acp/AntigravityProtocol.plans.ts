/**
 * agy reports its checklist only as `update_steps` tool calls, never as ACP `plan` updates.
 *
 * Adapted from upstream t3code `acp/AntigravityProtocol.ts` (`makeAntigravityUpdateStepsPlans`,
 * `antigravityUpdateSteps`); the child-subagent parsing is left behind. Each call carrying steps
 * becomes a plan update; its tool rows (including later updates that name it by id only) are
 * dropped. Not yet seen live on 1.6.1 (qualification: `update_steps` not observed).
 *
 * @module AntigravityProtocol.plans
 */
import type { AcpPlanUpdate, AcpToolCallState } from "./AcpRuntimeModel.ts";
import { normalizePlanStepStatus } from "./AcpRuntimeModel.toolCalls.ts";

const UPDATE_STEPS_TITLE = /^(?:Run|Running) update_steps\??$/;

export function isAntigravityUpdateStepsToolCall(
  toolCall: Pick<AcpToolCallState, "title" | "kind" | "data">,
): boolean {
  if (toolCall.kind !== undefined && toolCall.kind !== "other") return false;
  if (toolCall.data.name === "update_steps") return true;
  const title = typeof toolCall.data.title === "string" ? toolCall.data.title : toolCall.title;
  return UPDATE_STEPS_TITLE.test(title?.trim() ?? "");
}

/** The plan carried by an `update_steps` call's raw input, or undefined when it has no steps. */
export function antigravityPlanFromUpdateSteps(rawInput: unknown): AcpPlanUpdate | undefined {
  if (typeof rawInput !== "object" || rawInput === null) return undefined;
  const steps = (rawInput as { readonly steps?: unknown }).steps;
  if (!Array.isArray(steps)) return undefined;
  const plan = steps.flatMap((step: unknown, index) => {
    if (typeof step !== "object" || step === null) return [];
    const { title, status } = step as { readonly title?: unknown; readonly status?: unknown };
    if (typeof title !== "string") return [];
    return [
      {
        step: title.trim() || `Step ${index + 1}`,
        status: normalizePlanStepStatus(status === "done" ? "completed" : status),
      },
    ];
  });
  return plan.length > 0 ? { plan } : undefined;
}

export type AntigravityUpdateStepsResult =
  | { readonly _tag: "pass" }
  | { readonly _tag: "drop" }
  | { readonly _tag: "plan"; readonly plan: AcpPlanUpdate };

/**
 * Per-session tracker: feed every tool call update; `plan` means emit a plan update instead of
 * the tool row, `drop` means hide the row, `pass` means handle it as a normal tool call.
 */
export function makeAntigravityUpdateStepsTracker() {
  const calls = new Set<string>();
  return (toolCall: AcpToolCallState): AntigravityUpdateStepsResult => {
    if (isAntigravityUpdateStepsToolCall(toolCall)) calls.add(toolCall.toolCallId);
    if (!calls.has(toolCall.toolCallId)) return { _tag: "pass" };
    if (toolCall.status === "completed" || toolCall.status === "failed") {
      calls.delete(toolCall.toolCallId);
    }
    const plan = antigravityPlanFromUpdateSteps(toolCall.data.rawInput);
    return plan === undefined ? { _tag: "drop" } : { _tag: "plan", plan };
  };
}
