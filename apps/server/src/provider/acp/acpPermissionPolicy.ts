/**
 * Answers an ACP permission request from the thread's runtime mode (plan D4).
 *
 * - Reads are always allowed.
 * - `approval-required`: ask the user.
 * - `auto-accept-edits`: allow edit, delete and move requests whose changed paths are all inside
 *   the workspace; ask for everything else, including commands.
 * - `full-access`: allow (callers reply allow_once, never allow_always).
 *
 * The whole request is judged: a request whose `subject` is a command counts as execute whatever
 * its tool call kind says.
 *
 * @module acpPermissionPolicy
 */
import type { RuntimeMode } from "@bigbud/contracts";
import type * as EffectAcpSchema from "effect-acp/schema";

import {
  acpChangedPathsOfToolCall,
  acpChangedPathsStayInWorkspace,
  type AcpChangedPathOptions,
  type AcpWorkspaceRoots,
} from "./acpPermissionPolicy.paths.ts";

export type AcpPermissionDisposition = "allow" | "ask" | "deny";

/**
 * The permission request as received. `subject` is not in the generated ACP schema yet, so it is
 * read structurally when the agent sends it.
 */
export type AcpPermissionPolicyRequest = Pick<
  EffectAcpSchema.RequestPermissionRequest,
  "toolCall"
> & {
  readonly subject?: unknown;
};

function isReadKind(kind: string): boolean {
  return kind === "read" || kind === "search" || kind === "think";
}

function isMutationKind(kind: string): boolean {
  return kind === "edit" || kind === "delete" || kind === "move";
}

function requestKind(request: AcpPermissionPolicyRequest): string {
  const subject = request.subject;
  if (typeof subject === "object" && subject !== null && "type" in subject) {
    if (subject.type === "command") return "execute";
  }
  return request.toolCall.kind ?? "other";
}

export function acpPermissionDisposition(
  runtimeMode: RuntimeMode,
  request: AcpPermissionPolicyRequest,
  roots: AcpWorkspaceRoots,
  pathOptions?: AcpChangedPathOptions,
): AcpPermissionDisposition {
  const kind = requestKind(request);
  if (isReadKind(kind)) {
    return "allow";
  }
  switch (runtimeMode) {
    case "approval-required":
      return "ask";
    case "auto-accept-edits":
      return isMutationKind(kind) &&
        acpChangedPathsStayInWorkspace(
          acpChangedPathsOfToolCall(request.toolCall, pathOptions),
          roots,
        )
        ? "allow"
        : "ask";
    case "full-access":
      return "allow";
    default:
      // An unknown mode fails closed.
      return "deny";
  }
}
