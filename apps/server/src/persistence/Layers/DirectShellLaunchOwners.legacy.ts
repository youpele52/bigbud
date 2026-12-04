/**
 * Startup reconciliation of the direct-shell journal's legacy (version 1) owners. They were
 * written by the retired exact SSH/WSL shell launcher; no code path can verify or stop their
 * shells any more, so each one blocks its thread's (and project's) deletion until the person
 * explicitly forgets it. This pass only classifies and logs them, value-free (counts only), so
 * the state is visible in diagnostics. It never deletes a record or touches a process: the
 * classification is derived from the record itself (`isUnverifiableLegacyOwner`), so the UI can
 * offer Forget with an accurate explanation without a stored flag that could drift.
 *
 * @module DirectShellLaunchOwners.legacy
 */
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { isHostedDirectShellRecord } from "../../terminal/Layers/DirectShellLaunch.hosted";

export interface LegacyDirectShellOwnerCounts {
  /** Version 1 records: unverifiable legacy owners. */
  readonly legacy: number;
  /** Legacy records without a pre-dispatch lifecycle binding (never releasable, even in theory). */
  readonly withoutLifecycle: number;
  /** Rows whose JSON cannot be read at all. */
  readonly unreadable: number;
}

export function classifyLegacyDirectShellRows(
  rows: ReadonlyArray<{ readonly owner_json: string }>,
): LegacyDirectShellOwnerCounts {
  let legacy = 0;
  let withoutLifecycle = 0;
  let unreadable = 0;
  for (const row of rows) {
    let value: unknown;
    try {
      value = JSON.parse(row.owner_json);
    } catch {
      unreadable += 1;
      continue;
    }
    if (isHostedDirectShellRecord(value)) continue;
    legacy += 1;
    const intent = (value as { intent?: { lifecycle?: unknown } } | null)?.intent;
    if (!intent?.lifecycle) withoutLifecycle += 1;
  }
  return { legacy, withoutLifecycle, unreadable };
}

/** Runs once per journal construction (backend start). Failures are logged, never fatal. */
export const reconcileLegacyDirectShellOwners = Effect.fn("reconcileLegacyDirectShellOwners")(
  function* (sql: SqlClient.SqlClient) {
    const rows = yield* sql<{ owner_json: string }>`SELECT owner_json
      FROM direct_shell_launch_owners`;
    const counts = classifyLegacyDirectShellRows(rows);
    if (counts.legacy > 0 || counts.unreadable > 0)
      yield* Effect.logWarning(
        "direct shell journal holds unverifiable legacy owners; each blocks deletion until the user forgets it",
        counts,
      );
    return counts;
  },
  Effect.catch((error) =>
    Effect.logWarning("direct shell legacy owner reconciliation skipped", {
      reason: error._tag,
    }).pipe(Effect.as(undefined)),
  ),
);
