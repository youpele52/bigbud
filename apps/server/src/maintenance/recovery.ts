import { activeVersionVerified } from "./health.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Owner } from "./owner.ts";
import type { Installation } from "./inventory.ts";
import { fingerprint } from "./inventory.ts";
import type { Job } from "../delivery/store.ts";
import type { DeliveryOutcome } from "../delivery/dispatcher.ts";

// A crash can split an external write from the server transaction. Never infer
// non-execution from a lease timeout. Reconcile observable state, not exit code.
export async function recoverInterrupted(
  owner: Owner,
  job: Job,
  row: Installation | undefined,
  expected: string | null,
  proof: string,
  phase: string,
): Promise<DeliveryOutcome> {
  const facts = owner.desktop.facts();
  if (!row || !facts?.online) return "deferred";
  const p = row.program;
  const same = row.evidence === proof;
  const ready = same && expected !== null && (await activeVersionVerified(owner, row, expected));
  const staged =
    same && p.id === "desktop" && facts.state.downloadedVersion === expected && !!expected;
  if (p.id === "desktop" && ["downloading", "installing"].includes(facts.state.status))
    return "deferred";
  const outcome = ready ? "verified" : staged ? "staged" : "uncertain";
  const { sql, events } = owner;
  if (outcome === "uncertain" && phase !== "probing-2") {
    const next = phase === "started" ? "probing-1" : "probing-2";
    await Effect.runPromise(
      sql`UPDATE maintenance_receipts SET phase=${next},updated=${Date.now()} WHERE id=${job.id} AND phase=${phase}`,
    );
    return "deferred";
  }
  const commitNotice = await events.prepare(
    {
      id: job.id,
      installationId: p.id,
      timestamp: Date.now(),
      type: ready ? "success" : staged ? "info" : "error",
      title: ready
        ? `${p.name} updated`
        : staged
          ? "Update ready"
          : `Couldn’t verify the ${p.name} update`,
      description: ready
        ? "The installed version was verified."
        : staged
          ? "Ready on safe quit."
          : "Check the installation before trying again.",
    },
    { installationId: p.id, phase: outcome, owner: proof, version: expected },
  );
  await Effect.runPromise(
    sql.withTransaction(
      Effect.gen(function* () {
        const changed =
          yield* sql`UPDATE maintenance_receipts SET phase=${outcome},updated=${Date.now()} WHERE id=${job.id} AND phase=${phase} RETURNING id`;
        if (!changed.length) return;
        yield* commitNotice;
      }),
    ),
  );
  return ready || staged ? "delivered" : "permanent_failure";
}
const failure = Schema.Struct({
  outcome: Schema.Struct({ kind: Schema.Literal("failure_classified"), data: Schema.String }),
});
export async function classify(owner: Owner, id: string, result: string, attempt: number) {
  const evidence =
    result === "rejected"
      ? "warning"
      : result === "current"
        ? "routine_no_change"
        : result === "failed"
          ? "health_check_failed"
          : result === "uncertain"
            ? "uncertain_write"
            : result === "verified"
              ? "verified"
              : result === "deferred"
                ? "waiting"
                : result === "started"
                  ? "started"
                  : "payload_ready";
  const response = await owner.request({
    protocol_version: 1,
    owner_generation: 1,
    action: "classify_failure",
    input: {
      operation_id: id,
      attempt_id: `${id}.${attempt}`,
      phase: "install",
      evidence,
      reconciliation_complete: result !== "uncertain",
      evidence_digest: fingerprint(id, result, attempt),
    },
  });
  return Schema.decodeUnknownSync(failure)(response).outcome.data;
}
