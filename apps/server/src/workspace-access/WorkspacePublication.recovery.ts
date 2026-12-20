import type { WorkspacePublicationStatus } from "./WorkspaceOwner.receipt.ts";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import {
  acknowledgedCopy,
  deniedCopy,
  historicalCopyEvidence,
} from "../transfer/WorkspaceTransfer.copyReplay.ts";
import type { LocalWorkspaceAgentShape } from "../workspace-runtime/Services/LocalWorkspaceAgent.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { decodeSnapshot, snapshot } from "./WorkspaceTaskAccess.store.ts";
import {
  createEvidence,
  lookupPublication,
  type PublicationProof,
} from "./WorkspacePublication.ts";
import { notifyWorkspaceAccess } from "./WorkspaceAccessView.events.ts";

interface Services {
  readonly access: typeof WorkspaceTaskAccess.Service;
  readonly resolver: typeof WorkspaceDestinationResolver.Service;
  readonly agent: LocalWorkspaceAgentShape;
}
interface Pending {
  ticket: string | null;
  task_id: string;
  thread_id: string;
  backend_id: string;
  invocation_id: string;
  revision: number;
  snapshot: string;
  digest: string;
  generation: string;
  status: "dispatched" | "unknown";
  handle: string;
  turn_id: string;
  session_epoch: string;
  native_thread_id: string;
  native_turn_id: string;
}

// A lookup authenticates the historical owner, not the current contents of a
// path. A later replacement or deletion is unrelated to the publication ACK.
const query = Effect.fn("WorkspacePublication.status")(function* (
  services: Services,
  proof: PublicationProof,
) {
  const { resolver, agent } = services;
  const { owner } = proof.invocation.grant.destination;
  const { executionTargetId } = owner;
  const current = yield* resolver.resolveOwner({ executionTargetId });
  if (!isDeepStrictEqual({ ...owner, bindingRevision: current.bindingRevision }, current))
    return "unknown" as const;
  let status: WorkspacePublicationStatus = "unknown";
  if (executionTargetId === "local") {
    const connection = yield* Effect.tryPromise(() => agent.getConnection());
    const agentEpoch = agent.agentEpoch;
    if (!agentEpoch) return "unknown" as const;
    const result = yield* Effect.promise((signal) =>
      lookupPublication(
        proof,
        () =>
          agent.agentEpoch === agentEpoch
            ? { connection, agentEpoch, owner: current, transport: "local" }
            : undefined,
        signal,
      ),
    );
    status = result;
  } else if (resolver.publicationStatus) {
    status = yield* resolver.publicationStatus(proof);
  }
  return status !== "unknown" &&
    isDeepStrictEqual(yield* resolver.resolveOwner({ executionTargetId }), current)
    ? status
    : ("unknown" as const);
});

// Rotate through the partial index. An unreachable owner or corrupt row cannot
// hold up startup, starve later results, or cause a mutation to be retried.
export function publicationRecovery(sql: SqlClient.SqlClient, services: Services) {
  const { access, resolver } = services;
  let cursor: readonly [string, string] = ["", ""];
  const reconcile = Effect.fn("WorkspacePublication.reconcile")(function* (row: Pending) {
    if (row.status === "dispatched" && access.ownsGeneration(row.generation)) return false;
    const grant = yield* decodeSnapshot(row.snapshot);
    if (
      (yield* snapshot(grant)) !== row.snapshot ||
      grant.destination.owner.backendId !== row.backend_id
    )
      return false;
    const invocation = {
      backendId: row.backend_id,
      threadId: row.thread_id,
      taskId: row.task_id,
      revision: row.revision,
      invocationId: row.invocation_id,
      digest: row.digest,
      grant,
      handle: row.handle,
      sessionEpoch: row.session_epoch,
      turnId: row.turn_id,
      nativeThreadId: row.native_thread_id,
      nativeTurnId: row.native_turn_id,
    };
    let evidence = createEvidence(row.digest);
    let journal: { transfer_id: string; sequence: number; checkpoint: string } | undefined;
    const copy = grant.operation.startsWith("copy:create:");
    if (copy) {
      const [entry] = yield* sql<{
        transfer_id: string;
        sequence: number;
        checkpoint: string;
        source_snapshot: string;
      }>`
      SELECT w.transfer_id,w.sequence,w.checkpoint,g.snapshot AS source_snapshot FROM workspace_transfers w
      JOIN workspace_task_grants g ON g.task_id=w.task_id WHERE w.task_id=${row.task_id}
      AND ${row.invocation_id}='workspace-copy:'||w.transfer_id||CASE WHEN ${row.revision}=1 THEN '' ELSE ':r'||${row.revision} END
      AND length(CAST(w.checkpoint AS BLOB))<=65536 AND length(CAST(g.snapshot AS BLOB))<=65536
      AND CASE WHEN json_valid(g.snapshot) THEN json_extract(g.snapshot,'$.operation') END='copy:read:'||substr(${row.digest},13)`;
      if (!entry) return false;
      journal = entry;
      evidence = yield* historicalCopyEvidence({ ...row, ...entry }, "publishing");
    } else if (grant.operation !== "create") return false;
    if (!evidence) return false;
    const { version, size } = evidence;
    const status = yield* query(services, {
      invocation,
      version,
      size,
      ticket: row.ticket ?? undefined,
    }).pipe(
      Effect.timeout("6 seconds"),
      Effect.orElseSucceed(() => "unknown" as const),
    );
    if (
      status === "capacity" ||
      status === "retired" ||
      (status === "unknown" && row.status === "unknown")
    )
      return false;
    const confirmed = status === "confirmed";
    // Recheck the immutable dispatch proof after I/O. Never change task status,
    // reissue authority, or overwrite a concurrent terminal result.
    const changed =
      yield* sql`UPDATE workspace_task_receipts SET status=${confirmed ? "succeeded" : status === "denied" ? "failed" : "unknown"},
    result_id=${confirmed ? (copy ? acknowledgedCopy(version) : version) : copy && status === "denied" ? deniedCopy(version) : null},updated_at=unixepoch()
    WHERE task_id=${row.task_id} AND invocation_id=${row.invocation_id} AND revision=${row.revision}
      AND status=${row.status} AND result_id IS NULL AND snapshot=${row.snapshot} AND digest=${row.digest}
      AND EXISTS(SELECT 1 FROM workspace_task_turns u JOIN workspace_tasks t USING(task_id,backend_id,thread_id)
        JOIN projection_threads p ON p.thread_id=t.thread_id AND p.deleted_at IS NULL
        WHERE u.task_id=${row.task_id} AND u.revision=${row.revision} AND u.backend_id=${row.backend_id} AND u.thread_id=${row.thread_id}
          AND u.handle=${row.handle} AND u.native_thread_id=${row.native_thread_id} AND u.native_turn_id=${row.native_turn_id})
      AND (${journal?.transfer_id ?? null} IS NULL OR EXISTS (SELECT 1 FROM workspace_transfers w WHERE w.task_id=${row.task_id}
        AND w.transfer_id=${journal?.transfer_id ?? null} AND w.sequence=${journal?.sequence ?? null} AND w.checkpoint=${journal?.checkpoint ?? null}))
      RETURNING task_id`;
    if (changed.length) notifyWorkspaceAccess(access, invocation);
    return status !== "unknown" && changed.length === 1;
  });
  return Effect.gen(function* () {
    const backendId = resolver.localOwner?.backendId;
    if (!backendId) return 0;
    const rows =
      yield* sql<Pending>`SELECT k.ticket,r.task_id,r.invocation_id,r.revision,r.status,r.snapshot,r.digest,
    u.backend_id,u.thread_id,u.generation,u.handle,u.turn_id,u.session_epoch,u.native_thread_id,u.native_turn_id
    FROM workspace_task_receipts r JOIN workspace_task_turns u ON u.task_id=r.task_id AND u.revision=r.revision
    JOIN workspace_tasks t ON t.task_id=r.task_id AND t.thread_id=u.thread_id AND t.backend_id=u.backend_id
    JOIN projection_threads p ON p.thread_id=t.thread_id AND p.deleted_at IS NULL
    LEFT JOIN workspace_publication_tickets k ON k.task_id=r.task_id AND k.invocation_id=r.invocation_id
    WHERE r.status IN ('dispatched','unknown') AND r.result_id IS NULL
    AND (r.digest GLOB 'create:v1:*' OR r.digest GLOB 'copy:create:*') AND u.backend_id=${backendId}
    AND u.native_thread_id<>'' AND u.native_turn_id<>'' AND u.handle<>'' AND t.assignment_id IS NULL
    AND length(CAST(r.snapshot AS BLOB))<=65536 AND length(r.digest)<=180
    AND (r.task_id,r.invocation_id)>(${cursor[0]},${cursor[1]})
    ORDER BY r.task_id,r.invocation_id LIMIT 16`;
    const results = yield* Effect.forEach(
      rows,
      (row) => reconcile(row).pipe(Effect.orElseSucceed(() => false)),
      { concurrency: 2 },
    );
    const last = rows.at(-1);
    cursor = last && rows.length === 16 ? [last.task_id, last.invocation_id] : ["", ""];
    return results.filter(Boolean).length;
  });
}

// Only committed outbox rows can reach the retire operation. A lost retirement
// reply leaves the row intact for retry, never a request to publish again.
export function publicationRetirement(sql: SqlClient.SqlClient, services: Services) {
  let cursor = "";
  return Effect.gen(function* () {
    const backendId = services.resolver.localOwner?.backendId;
    if (!backendId) return 0;
    const rows = yield* sql<{
      ticket: string;
      version: string;
      size: number;
      revision: number;
      snapshot: string;
    }>`SELECT ticket,version,size,revision,snapshot FROM workspace_publication_tickets WHERE backend_id=${backendId} AND settled=1 AND ticket>${cursor} ORDER BY ticket LIMIT 64`;
    const results = yield* Effect.forEach(
      rows,
      (row) =>
        Effect.gen(function* () {
          const { ticket, version, size, revision } = row;
          const grant = yield* decodeSnapshot(row.snapshot);
          if (
            grant.destination.owner.backendId !== backendId ||
            !/^(?:create|copy:create:[a-f0-9]{64})$/u.test(grant.operation)
          )
            return 0;
          const status = yield* query(services, {
            retire: true,
            ticket,
            version,
            size,
            invocation: { grant, revision, backendId },
          }).pipe(Effect.timeout("6 seconds"));
          if (status !== "retired") return 0;
          const deleted =
            yield* sql`DELETE FROM workspace_publication_tickets WHERE ticket=${ticket} AND backend_id=${backendId} AND settled=1 AND version=${version} AND size=${size} AND snapshot=${row.snapshot} AND revision=${revision} RETURNING ticket`;
          return deleted.length;
        }).pipe(Effect.orElseSucceed(() => 0)),
      { concurrency: 2 },
    );
    cursor = rows.length === 64 ? rows.at(-1)!.ticket : "";
    return results.reduce((sum, n) => sum + n, 0);
  });
}
