/**
 * Choosing a reply option from an ACP `session/request_permission` request by option kind.
 *
 * @module acpPermissionOptions
 */
import type * as EffectAcpSchema from "effect-acp/schema";

type PermissionOptions = Pick<EffectAcpSchema.RequestPermissionRequest, "options">;

/** The reply kinds bigbud may send; `reject_always` is never chosen. */
export type AcpPermissionReplyKind = "allow_once" | "allow_always" | "reject_once";

export type AcpPermissionOptionSelection =
  | { readonly _tag: "selected"; readonly optionId: string }
  | { readonly _tag: "missing"; readonly kind: AcpPermissionReplyKind };

function optionIdOfKind(
  request: PermissionOptions,
  kind: AcpPermissionReplyKind,
): string | undefined {
  const option = request.options.find((candidate) => candidate.kind === kind);
  return typeof option?.optionId === "string" && option.optionId.trim()
    ? option.optionId.trim()
    : undefined;
}

/**
 * The optionId the agent offered for `decision`, matched by kind rather than by id, so agents
 * whose ids are not `allow-once`/`reject-once` are answered correctly. When no option of that kind
 * exists the result says so; callers decide how to fail.
 */
export function selectAcpPermissionOptionId(
  request: PermissionOptions,
  decision: AcpPermissionReplyKind,
): AcpPermissionOptionSelection {
  const optionId = optionIdOfKind(request, decision);
  return optionId === undefined
    ? { _tag: "missing", kind: decision }
    : { _tag: "selected", optionId };
}

/** `allow-always-first` (default) falls back to allow_once; `allow-once-only` never allows always. */
export type AutoApprovePreference = "allow-always-first" | "allow-once-only";

export function selectAutoApprovedPermissionOption(
  request: PermissionOptions,
  preference: AutoApprovePreference = "allow-always-first",
): string | undefined {
  if (preference === "allow-always-first") {
    const allowAlways = optionIdOfKind(request, "allow_always");
    if (allowAlways !== undefined) {
      return allowAlways;
    }
  }
  return optionIdOfKind(request, "allow_once");
}
