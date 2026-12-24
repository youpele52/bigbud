import { Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { isRemoteAgentExecutionTarget } from "../remote-agent/remoteAgentTransport.ts";
import { parseSshExecutionTarget } from "../ssh/sshExecutionTarget.ts";
import { trustedSshTargetIds } from "../ssh/sshTrustedTargets.ts";

export type WorkspaceRemoteSelector =
  | { readonly executionTargetId: string }
  | { readonly alias: string };
export type WorkspaceRemoteFailure = "offline" | "untrusted" | "unavailable";
export type SavedWorkspaceTarget = (
  selector: WorkspaceRemoteSelector,
) => Effect.Effect<string, WorkspaceRemoteFailure>;

/** A saved profile is only a target selector, not authorization for its remote backend.
 * This route stays on the separately authenticated SSH agent throughout. */
export function makeSavedWorkspaceTarget(
  sql: SqlClient.SqlClient,
  trusted = trustedSshTargetIds,
): SavedWorkspaceTarget {
  return Effect.fn("WorkspaceRemoteTargets.saved")(function* (selector) {
    const id = "executionTargetId" in selector ? selector.executionTargetId : null;
    const alias = "alias" in selector ? selector.alias.toLowerCase() : null;
    // Include disconnected and otherwise unavailable matches when testing ambiguity.
    const rows = yield* sql<{ target: string; label: string | null }>`
      SELECT DISTINCT workspace_execution_target_id AS target, NULL AS label
      FROM projection_projects WHERE deleted_at IS NULL AND deleting_at IS NULL
        AND workspace_root IS NOT NULL AND workspace_execution_target_id LIKE 'ssh:%'
        AND (${id} IS NULL OR workspace_execution_target_id = ${id})
      UNION SELECT execution_target_id AS target, label FROM remote_backend_profiles
        WHERE ${id} IS NULL OR execution_target_id = ${id}
      LIMIT 513`.pipe(Effect.mapError(() => "unavailable" as const));
    if (rows.length > 512) return yield* Effect.fail("unavailable" as const);
    const matches = new Set<string>();
    for (const { target, label } of rows) {
      const parsed = parseSshExecutionTarget(target);
      if (!parsed || parsed.executionTargetId !== target) continue;
      if (id === target || alias === parsed.host.toLowerCase() || alias === label?.toLowerCase())
        matches.add(target);
    }
    const target = matches.values().next().value;
    if (!target || matches.size !== 1) return yield* Effect.fail("untrusted" as const);
    if (!isRemoteAgentExecutionTarget(target)) return yield* Effect.fail("unavailable" as const);
    // The SSH owner, not a project row or a known_hosts file, records approved targets.
    const approved = yield* Effect.tryPromise({
      try: () => trusted(),
      catch: () => "unavailable" as const,
    });
    if (!approved.includes(target)) return yield* Effect.fail("untrusted" as const);
    return target;
  });
}
