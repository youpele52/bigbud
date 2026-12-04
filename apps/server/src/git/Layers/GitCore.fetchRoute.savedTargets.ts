import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { trustedSshTargetIds } from "../../ssh/sshTrustedTargets.ts";

/**
 * Target ids bigbud holds a record for besides live projects (U14/U15 target set): saved
 * remote-backend targets, approved alias descriptors, targets with an owner connection
 * transition or a durable disconnect, and hosts the owner verified (this process, or the owner's own record from an earlier run). A
 * failed read fails the caller closed to the owner path.
 *
 * @module GitCore.fetchRoute.savedTargets
 */
export const listSavedSshTargetIds = Effect.fn("listSavedSshTargetIds")(function* (
  sql: SqlClient.SqlClient | undefined,
) {
  const rows =
    sql === undefined
      ? []
      : yield* sql<{ readonly targetId: string }>`
          SELECT execution_target_id AS targetId FROM remote_backend_profiles
          UNION SELECT target_id FROM ssh_alias_descriptor_bindings
          UNION SELECT target_id FROM ssh_target_transition
          UNION SELECT target_id FROM remote_execution_target_disconnects
        `;
  const trusted = yield* Effect.tryPromise({
    try: () => trustedSshTargetIds(),
    catch: () => new Error("The SSH owner's verified-target record could not be read."),
  });
  return [...rows.map((row) => row.targetId), ...trusted];
});
