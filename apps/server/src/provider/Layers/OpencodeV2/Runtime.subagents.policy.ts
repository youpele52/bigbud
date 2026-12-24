/**
 * When OpenCode V2 native subagents may run, and whether any still does.
 *
 * Subagents are allowed only in local Full access (`v2SharedToolPolicy`). A running child keeps
 * the permissions it inherited at launch, so the parent's deny rule is restored only once no
 * child runs: a mode change away from Full access is refused while one does, and the existing
 * restart path applies the deny rule before the next message once they have finished.
 *
 * @module OpencodeV2Runtime.subagents.policy
 */
import type { ProviderSession } from "@bigbud/contracts";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import { v2PermissionEffect } from "./Runtime.policy.match.ts";
import { goneV2Subagents, pendingV2Subagents } from "./Runtime.providerTurns.ts";
import { v2ObservedSubagents } from "./Runtime.subagents.ts";
import { V2_SUBAGENT_TOOL_NAME } from "./Runtime.subagents.map.ts";

export const V2_SUBAGENTS_RUNNING_MODE_CHANGE =
  "OpenCode v2 subagents started in Full access are still running. The access mode changes once they finish, or after Stop.";

/** This exact local parent currently grants native subagents (local Full access only). */
export function v2AllowsNativeSubagents(session: V2RuntimeSession): boolean {
  return (
    session.session.runtimeMode === "full-access" &&
    (session.session.providerRuntimeExecutionTargetId ?? "local") === "local" &&
    (session.session.workspaceExecutionTargetId ?? "local") === "local" &&
    Boolean(session.toolPolicy) &&
    v2PermissionEffect(session.toolPolicy!, V2_SUBAGENT_TOOL_NAME, "*") === "allow"
  );
}

/** Children still running: unreported launches the observer has not seen end, plus live ones. */
export function v2LiveSubagents(session: V2RuntimeSession): Set<string> {
  const { live, ended } = v2ObservedSubagents(session);
  const gone = goneV2Subagents(session);
  for (const id of pendingV2Subagents(session)) if (!ended.has(id) && !gone.has(id)) live.add(id);
  return live;
}

/**
 * Whether Stop, archive and shutdown must look for native children of this parent: subagents are
 * allowed now, or native history shows this parent launched one that has not reported. Children
 * merely observed elsewhere stay read-only. With the qualified family guard attached every launch
 * is enrolled or refused by it, so `Runtime.family.stop.ts` owns those children instead.
 */
export function v2MayHaveNativeSubagents(session: V2RuntimeSession): boolean {
  if (session.detachSubagentGuard) return false;
  return v2AllowsNativeSubagents(session) || pendingV2Subagents(session).size > 0;
}

/** Refuse leaving Full access while a child launched under it still runs. */
export function assertV2RuntimeModeChange(
  session: V2RuntimeSession,
  next: ProviderSession["runtimeMode"],
): void {
  if (session.session.runtimeMode !== "full-access" || next === "full-access") return;
  if (v2LiveSubagents(session).size) throw new Error(V2_SUBAGENTS_RUNNING_MODE_CHANGE);
}
