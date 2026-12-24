import { lookupPublication } from "../workspace-access/WorkspacePublication.ts";
import { createHash } from "node:crypto";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Schema from "effect/Schema";
import { workspaceScopesOverlap } from "../workspace-access/WorkspaceDestination.paths.ts";
import type { WorkspaceCopyInput, WorkspaceCopyOwners } from "./WorkspaceTransfer.copyOwners.ts";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { WorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import { decodeSnapshot, snapshot } from "../workspace-access/WorkspaceTaskAccess.store.ts";
import type { Grant, Receipt, TaskRef } from "../workspace-access/WorkspaceTaskAccess.types.ts";
import { workspaceTransferEndpoint } from "./WorkspaceTransfer.access.ts";
import type { WorkspaceCopyResult } from "./WorkspaceTransfer.copy.ts";
import {
  decodeWorkspaceCopyCheckpoint,
  type WorkspaceCopyCheckpoint,
} from "./WorkspaceTransfer.journal.ts";
import type { WorkspaceTransferRequest } from "./WorkspaceTransfer.types.ts";

const canonical = Schema.decodeUnknownSync(WorkspaceDestination);
export function verifiedCopyPair(
  input: Pick<WorkspaceCopyInput, "transferId" | "operation" | "overwrite"> & {
    source: Pick<WorkspaceCopyInput["source"], "destination">;
    destination: Pick<WorkspaceCopyInput["destination"], "destination">;
  },
): readonly [Grant, Grant] {
  const source = canonical(input.source.destination);
  const destination = canonical(input.destination.destination);
  if (
    !input.transferId.trim() ||
    (input.operation !== undefined && input.operation !== "copy") ||
    (input.overwrite !== undefined && input.overwrite !== "create") ||
    source.owner.backendId !== destination.owner.backendId ||
    source.id === destination.id ||
    !source.leafIdentity ||
    destination.leafIdentity !== null ||
    workspaceScopesOverlap(source, destination) ||
    [source, destination].some(
      (file) =>
        file.revision !== file.owner.bindingRevision ||
        !["darwin", "linux"].includes(file.owner.platform) ||
        file.suffix.length !== 1,
    )
  )
    throw new Error("Workspace copy requires qualified exact files and an absent destination.");
  const from = workspaceTransferEndpoint(source);
  const to = workspaceTransferEndpoint(destination);
  if (
    (from.ownerId === to.ownerId || source.owner.hostIdentity === destination.owner.hostIdentity) &&
    from.rootId === to.rootId &&
    from.path === to.path
  )
    throw new Error("Workspace copy aliases its source.");
  const key = createHash("sha256")
    .update(JSON.stringify(["copy", "create", input.transferId, source, destination]))
    .digest("hex");
  return [
    { destination: source, operation: `copy:read:${key}` },
    { destination, operation: `copy:create:${key}` },
  ];
}

export const copyIdentity = (transferId: string, grant: Grant, revision = 1) => ({
  grant,
  invocationId: `workspace-copy:${transferId}${revision === 1 ? "" : `:r${revision}`}`,
  digest: grant.operation,
});

export function copyRequest(
  task: TaskRef,
  transferId: string,
  grants: readonly [Grant, Grant],
  version: string,
  size: number,
): WorkspaceTransferRequest {
  return {
    transferId,
    taskId: task.taskId,
    revision: task.revision,
    operation: "copy",
    overwrite: "create",
    source: { ...workspaceTransferEndpoint(grants[0].destination), version, size },
    destination: { ...workspaceTransferEndpoint(grants[1].destination), version: null },
  };
}

const unknown = { status: "publicationUncertain" } as const;

// Only a correlated publish ACK or an authenticated status result may record
// these markers. Neither is an owner lookup token or inferred from file contents.
export const deniedCopy = (version: string) => `scoped-copy:denied:v1:${version}`;
export const acknowledgedCopy = (version: string) => `scoped-copy:ack:v1:${version}`;

export function ownerConfirmation(checkpoint: WorkspaceCopyCheckpoint) {
  const { version, size } = checkpoint.request.source;
  return (
    checkpoint.phase === "confirmed" &&
    checkpoint.ownerVersion === version &&
    /^[a-f0-9]{64}$/u.test(version) &&
    checkpoint.prefix.digest === version &&
    checkpoint.prefix.offset === size
  );
}

interface RecoveryRow {
  readonly transfer_id: string;
  readonly invocation_id: string;
  readonly task_id: string;
  readonly backend_id: string;
  readonly thread_id: string;
  readonly revision: number;
  readonly checkpoint: string;
  readonly snapshot: string;
  readonly source_snapshot: string;
  readonly digest: string;
  readonly sequence: number;
}

// Validate the full historical pair against its dispatch revision. Neither a newer
// task revision nor revocation can turn a committed owner ACK into a new grant.
export const historicalCopyEvidence = Effect.fn("WorkspaceCopy.historicalEvidence")(
  function* (row: RecoveryRow, phase: "publishing" | "confirmed") {
    const read = yield* decodeSnapshot(row.source_snapshot);
    const create = yield* decodeSnapshot(row.snapshot);
    return yield* Effect.try(() => {
      const transferId = row.transfer_id;
      const checkpoint = decodeWorkspaceCopyCheckpoint(JSON.parse(row.checkpoint));
      if (
        checkpoint.phase !== phase ||
        (phase === "confirmed" && !ownerConfirmation(checkpoint)) ||
        read.destination.owner.backendId !== row.backend_id ||
        checkpoint.prefix.digest !== checkpoint.request.source.version ||
        checkpoint.prefix.offset !== checkpoint.request.source.size ||
        !/^[a-f0-9]{64}$/u.test(checkpoint.prefix.digest)
      )
        return null;
      const grants = verifiedCopyPair({ transferId, source: read, destination: create });
      if (!isDeepStrictEqual(grants, [read, create]) || row.digest !== grants[1].operation)
        return null;
      const task = {
        taskId: row.task_id,
        revision: row.revision,
        threadId: row.thread_id,
        backendId: row.backend_id,
      };
      const { version, size } = checkpoint.request.source;
      return isDeepStrictEqual(
        checkpoint.request,
        copyRequest(task, transferId, grants, version, size),
      )
        ? { version, size, grant: create }
        : null;
    });
  },
  Effect.catch(() => Effect.succeed(null)),
);

// SQLite only. Bound the number and size of rows decoded on startup. Skip corrupt,
// incomplete and legacy records; never infer publication from a stage or prefix.
export const recoverWorkspaceCopies = Effect.fn("recoverWorkspaceCopies")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows =
    yield* sql<RecoveryRow>`SELECT w.transfer_id,w.task_id,w.sequence,w.checkpoint,t.backend_id,t.thread_id,
    r.invocation_id,r.revision,r.snapshot,r.digest,g.snapshot AS source_snapshot
    FROM workspace_transfers w
    JOIN workspace_task_receipts r ON r.task_id=w.task_id AND r.invocation_id='workspace-copy:'||w.transfer_id||CASE WHEN r.revision=1 THEN '' ELSE ':r'||r.revision END
    JOIN workspace_tasks t ON t.task_id=w.task_id
    JOIN projection_threads p ON p.thread_id=t.thread_id AND p.deleted_at IS NULL
    JOIN workspace_task_grants g ON g.task_id=w.task_id
    WHERE r.status IN ('dispatched','unknown') AND r.result_id IS NULL
      AND length(CAST(w.checkpoint AS BLOB)) <= 65536 AND length(CAST(r.snapshot AS BLOB)) <= 65536
      AND length(CAST(g.snapshot AS BLOB)) <= 65536
      AND CASE WHEN json_valid(w.checkpoint) THEN json_extract(w.checkpoint,'$.phase') END='confirmed'
      AND CASE WHEN json_valid(g.snapshot) THEN json_extract(g.snapshot,'$.operation') END='copy:read:'||substr(r.digest,13)
      AND EXISTS(SELECT 1 FROM workspace_task_turns u WHERE u.task_id=t.task_id AND u.revision=r.revision
        AND u.backend_id=t.backend_id AND u.thread_id=t.thread_id AND u.native_thread_id<>'' AND u.native_turn_id<>'')
    ORDER BY w.rowid LIMIT 64`;
  let settled = 0;
  for (const row of rows) {
    const version = (yield* historicalCopyEvidence(row, "confirmed"))?.version;
    if (!version) continue;
    const updated =
      yield* sql`UPDATE workspace_task_receipts SET status='succeeded',result_id=${version},updated_at=unixepoch()
      WHERE task_id=${row.task_id} AND invocation_id=${row.invocation_id} AND revision=${row.revision}
      AND status IN ('dispatched','unknown') AND result_id IS NULL AND digest=${row.digest} AND snapshot=${row.snapshot}
      AND EXISTS(SELECT 1 FROM workspace_transfers WHERE task_id=${row.task_id} AND transfer_id=${row.transfer_id}
        AND sequence=${row.sequence} AND checkpoint=${row.checkpoint}) RETURNING invocation_id`;
    settled += updated.length;
  }
  return settled;
});

// Only settle historical evidence, never dispatch or mint a new lease from a persisted
// turn. The owner adapter returns `written` only after a correlated publish ACK with
// the staged SHA-256. A digest computed before publication is not that evidence.
export async function reconcileWorkspaceCopy(
  services: {
    sql: SqlClient.SqlClient;
    access: typeof WorkspaceTaskAccess.Service;
    current?: WorkspaceCopyOwners["current"];
  },
  task: TaskRef,
  transferId: string,
  grants: readonly [Grant, Grant],
  current: WorkspaceCopyCheckpoint | undefined,
): Promise<WorkspaceCopyResult> {
  const { sql, access } = services;
  const identity = copyIdentity(transferId, grants[1], current?.request.revision ?? task.revision);
  const [row] = await Effect.runPromise(sql<{
    revision: number;
    status: Receipt["status"];
    result_id: string | null;
    snapshot: string;
    digest: string;
    handle: string;
    turn_id: string;
    session_epoch: string;
    native_thread_id: string | null;
    native_turn_id: string | null;
  }>`SELECT r.revision,r.status,r.result_id,r.snapshot,r.digest,t.handle,t.turn_id,t.session_epoch,t.native_thread_id,t.native_turn_id
    FROM workspace_task_receipts r JOIN workspace_task_turns t ON t.task_id=r.task_id AND t.revision=r.revision
    WHERE r.task_id=${task.taskId} AND r.invocation_id=${identity.invocationId}
      AND t.backend_id=${task.backendId} AND t.thread_id=${task.threadId}`);
  if (
    !row ||
    row.digest !== identity.digest ||
    row.snapshot !== (await Effect.runPromise(snapshot(identity.grant))) ||
    !row.native_thread_id ||
    !row.native_turn_id
  )
    return unknown;
  if (!current) return row.status === "failed" ? { status: "denied" } : unknown;
  const { version, size } = current.request.source;
  if (
    row.revision !== current.request.revision ||
    !isDeepStrictEqual(
      current.request,
      copyRequest({ ...task, revision: row.revision }, transferId, grants, version, size),
    ) ||
    current.prefix.digest !== version ||
    current.prefix.offset !== size
  )
    return unknown;
  if (current.phase === "denied") return row.status === "failed" ? { status: "denied" } : unknown;
  // A publishing row alone, a matching destination file, or even an untagged
  // digest is insufficient. The separately committed task ACK must belong to
  // the exact dispatch and pair checked above. Only a scoped status lookup is safe.
  if (
    current.phase === "publishing" &&
    row.status === "failed" &&
    row.result_id === deniedCopy(version)
  )
    return { status: "denied" };
  if (
    (current.phase === "publishing" || ownerConfirmation(current)) &&
    row.status === "succeeded" &&
    /^[a-f0-9]{64}$/u.test(version) &&
    row.result_id === acknowledgedCopy(version)
  )
    return { status: "copied", version, size };
  const confirmed = ownerConfirmation(current);
  if (row.status === "dispatched" || row.status === "unknown") {
    const invocation = {
      ...identity,
      backendId: task.backendId,
      threadId: task.threadId,
      taskId: task.taskId,
      revision: row.revision,
      handle: row.handle,
      turnId: row.turn_id,
      sessionEpoch: row.session_epoch,
      nativeThreadId: row.native_thread_id,
      nativeTurnId: row.native_turn_id,
    };
    if (current.phase === "publishing" && services.current && row.result_id === null) {
      const [bound] = await Effect.runPromise(
        sql<{
          ticket: string;
        }>`SELECT ticket FROM workspace_publication_tickets WHERE task_id=${task.taskId} AND invocation_id=${identity.invocationId}`,
      );
      const status = await lookupPublication(
        { invocation, version, size, ticket: bound?.ticket },
        services.current,
        AbortSignal.timeout(5000),
      );
      if (status === "denied") {
        await Effect.runPromise(access.settle(invocation, "failed", deniedCopy(version)));
        return { status: "denied" };
      }
      if (status === "confirmed") {
        await Effect.runPromise(access.settle(invocation, "succeeded", acknowledgedCopy(version)));
        return { status: "copied", version, size };
      }
    }
    await Effect.runPromise(
      access.settle(invocation, confirmed ? "succeeded" : "unknown", confirmed ? version : null),
    );
  } else if (row.status !== "succeeded" || row.result_id !== version) return unknown;
  return confirmed ? { status: "copied", version, size } : unknown;
}
