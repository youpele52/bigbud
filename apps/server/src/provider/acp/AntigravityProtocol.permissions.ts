/**
 * Antigravity permission requests: approval presentation and reply selection (plan D4).
 *
 * Adapted from upstream t3code `acp/AntigravityProtocol.ts` (`antigravityApprovalOptions`,
 * `antigravityApprovalPresentation`, `isAntigravityUserInputRequest`,
 * `extractAntigravityUserInputQuestion`). agy 1.6.1 offers only `allow`/`allow_once` and
 * `deny`/`reject_once` (G6); bigbud never sends `allow_always`, and a missing option kind is
 * answered `cancelled`, never with another kind.
 *
 * @module AntigravityProtocol.permissions
 */
import type { ProviderApprovalDecision, ProviderUserInputAnswers } from "@bigbud/contracts";
import type { UserInputQuestion } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import type * as EffectAcpSchema from "effect-acp/schema";

import type { AcpPermissionDisposition } from "./acpPermissionPolicy.ts";
import {
  selectAcpPermissionOptionId,
  selectAutoApprovedPermissionOption,
} from "./acpPermissionOptions.ts";

type PermissionRequest = Pick<EffectAcpSchema.RequestPermissionRequest, "options" | "toolCall">;
type PermissionResponse = EffectAcpSchema.RequestPermissionResponse;

/** agy offers no "allow always", so the approval card shows no session-wide option. */
export const ANTIGRAVITY_SESSION_APPROVAL_AVAILABLE = false;

export const ANTIGRAVITY_CANCELLED_PERMISSION: PermissionResponse = {
  outcome: { outcome: "cancelled" },
};

const COMMAND_KEYS = ["CommandLine", "command_line", "commandLine", "command"] as const;
/** agy's native raw-input keys for a file an edit changes (`write_file` sends `Path`). */
export const ANTIGRAVITY_EDIT_PATH_KEYS = [
  "TargetFile",
  "target_file",
  "AbsolutePath",
  "absolute_path",
  "Path",
] as const;
const READ_PATH_KEYS = ["AbsolutePath", "absolute_path", "Path", "File", "DirectoryPath"];

function firstString(value: unknown, keys: ReadonlyArray<string>): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  for (const key of keys) {
    const entry = (value as Record<string, unknown>)[key];
    if (typeof entry === "string" && entry.trim().length > 0) return entry.trim();
  }
  return undefined;
}

/** The full native command of a request, never truncated. */
export function antigravityPermissionCommand(request: PermissionRequest): string | undefined {
  return firstString(request.toolCall.rawInput, COMMAND_KEYS);
}

/**
 * The approval card's detail: the whole command, else the edited or read path, else undefined
 * (callers fall back to `parsePermissionRequest(...).detail`).
 */
export function antigravityApprovalDetail(request: PermissionRequest): string | undefined {
  const command = antigravityPermissionCommand(request);
  if (command !== undefined) return command;
  const kind = request.toolCall.kind;
  const location = request.toolCall.locations?.[0]?.path;
  if (kind === "edit" || kind === "delete" || kind === "move") {
    return location ?? firstString(request.toolCall.rawInput, ANTIGRAVITY_EDIT_PATH_KEYS);
  }
  if (kind === "read") {
    const path = location ?? firstString(request.toolCall.rawInput, READ_PATH_KEYS);
    return path === undefined ? undefined : `Read ${path}`;
  }
  return undefined;
}

function selected(optionId: string): PermissionResponse {
  return { outcome: { outcome: "selected", optionId } };
}

/**
 * The reply to a user's decision. `acceptForSession` is answered allow-once because agy has no
 * allow-always; `cancel`, or an option kind the agent did not offer, is `cancelled`.
 */
export function antigravityPermissionReply(
  request: PermissionRequest,
  decision: ProviderApprovalDecision,
): PermissionResponse {
  if (decision === "cancel") return ANTIGRAVITY_CANCELLED_PERMISSION;
  const kind = decision === "decline" ? "reject_once" : "allow_once";
  const selection = selectAcpPermissionOptionId(request, kind);
  return selection._tag === "selected"
    ? selected(selection.optionId)
    : ANTIGRAVITY_CANCELLED_PERMISSION;
}

/** The automatic reply for a policy disposition, or undefined when the user must be asked. */
export function antigravityPolicyReply(
  request: PermissionRequest,
  disposition: AcpPermissionDisposition,
): PermissionResponse | undefined {
  switch (disposition) {
    case "allow": {
      const optionId = selectAutoApprovedPermissionOption(request, "allow-once-only");
      // No allow-once option: never fall back to another kind; ask instead.
      return optionId === undefined ? undefined : selected(optionId);
    }
    case "deny":
      return antigravityPermissionReply(request, "decline");
    case "ask":
      return undefined;
  }
}

/**
 * Older agy versions sent their questions as permission requests whose tool call id starts with
 * `interaction_`. 1.6.1 uses `elicitation/create` instead (G6); this stays as a defensive check
 * so such a request is never approved by policy.
 */
export function isAntigravityQuestionPermissionRequest(request: PermissionRequest): boolean {
  return request.toolCall.toolCallId.startsWith("interaction_");
}

/** A single-choice question for an `interaction_` request; option ids are the agent's ids. */
export function antigravityPermissionQuestion(
  request: PermissionRequest,
): UserInputQuestion | undefined {
  if (!isAntigravityQuestionPermissionRequest(request) || request.options.length === 0) {
    return undefined;
  }
  const ids = new Set<string>();
  for (const option of request.options) {
    if (!option.optionId.trim() || ids.has(option.optionId)) return undefined;
    ids.add(option.optionId);
  }
  return {
    id: request.toolCall.toolCallId,
    header: "Question",
    question: request.toolCall.title?.trim() || "Choose an option.",
    multiSelect: false,
    options: request.options.map((option) => {
      const label = option.name.trim() || option.optionId;
      return { id: option.optionId, label, description: label };
    }),
  };
}

/** The selected option for an `interaction_` answer (by id, else a unique label), or cancel. */
export function antigravityPermissionQuestionReply(
  request: PermissionRequest,
  answers: ProviderUserInputAnswers,
): PermissionResponse {
  const raw = answers[request.toolCall.toolCallId];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || !antigravityPermissionQuestion(request)) {
    return ANTIGRAVITY_CANCELLED_PERMISSION;
  }
  const exact = request.options.find((option) => option.optionId === value);
  if (exact) return selected(exact.optionId);
  const byLabel = request.options.filter(
    (option) => (option.name.trim() || option.optionId) === value,
  );
  return byLabel.length === 1 ? selected(byLabel[0]!.optionId) : ANTIGRAVITY_CANCELLED_PERMISSION;
}
