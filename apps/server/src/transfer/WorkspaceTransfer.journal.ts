import { NonNegativeInt, PositiveInt } from "@bigbud/contracts/core/baseSchemas.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { TaskRef } from "../workspace-access/WorkspaceTaskAccess.types.ts";
import type {
  WorkspaceTransferCheckpoint,
  WorkspaceTransferJournal,
} from "./WorkspaceTransfer.types.ts";

const text = Schema.NonEmptyString;
const endpoint = Schema.Struct({
  kind: Schema.Literals(["local", "remote"]),
  ownerId: text,
  rootId: text,
  path: text,
  fileId: text,
  version: Schema.NullOr(text),
});
const request = Schema.Struct({
  transferId: text,
  taskId: text,
  revision: NonNegativeInt,
  source: Schema.Struct({ ...endpoint.fields, version: text, size: NonNegativeInt }),
  destination: endpoint,
  operation: Schema.Literals(["copy", "move"]),
  overwrite: Schema.Literals(["create", "replace", "ask"]),
});
const prefix = Schema.Struct({ offset: NonNegativeInt, digest: text });
const receipt = Schema.Struct({
  ...prefix.fields,
  endpoint,
  stagingId: text,
  transferId: text,
  publicationId: text,
});
const common = { request, stagingId: text, prefix };
// Project both writes and reads. A transport's extra runtime fields must not become durable.
const project = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({
      ...common,
      phase: Schema.Literals(["staging", "publishing", "discarding", "moving", "retained"]),
    }),
    Schema.Struct({ ...common, phase: Schema.Literals(["published", "removing"]), receipt }),
    Schema.Struct({
      ...common,
      phase: Schema.Literal("finished"),
      result: Schema.Struct({
        status: Schema.Literals(["copied", "moved", "bothCopies", "removalUncertain"]),
        receipt,
      }),
    }),
  ]),
);

// Scoped creation returns an authenticated publication acknowledgement and version,
// not a resumable stage or a publication ID. Keep this evidence distinct from the
// two-stream protocol; legacy synthetic receipts cannot decode as owner evidence.
export const decodeWorkspaceCopyCheckpoint = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({
      request,
      prefix,
      phase: Schema.Literal("streaming"),
      ownerRevisions: Schema.optional(Schema.Struct({ read: PositiveInt, create: PositiveInt })),
    }),
    Schema.Struct({
      request,
      prefix,
      phase: Schema.Literals(["publishing", "denied"]),
    }),
    Schema.Struct({ request, prefix, phase: Schema.Literal("confirmed"), ownerVersion: text }),
  ]),
);
export type WorkspaceCopyCheckpoint = ReturnType<typeof decodeWorkspaceCopyCheckpoint>;

// The server owns its SQLite database. Fence overlapping calls across per-turn adapters,
// and CAS each independent checkpoint so stale snapshots cannot replace newer commits.
const active = new Set<string>();
export function makeWorkspaceTransferJournal(
  sql: SqlClient.SqlClient,
  task: TaskRef,
): WorkspaceTransferJournal {
  return journal<WorkspaceTransferCheckpoint>(sql, task, project, true);
}

export function makeWorkspaceCopyJournal(sql: SqlClient.SqlClient, task: TaskRef) {
  return journal<WorkspaceCopyCheckpoint>(sql, task, decodeWorkspaceCopyCheckpoint);
}

function journal<T extends { readonly request: WorkspaceTransferCheckpoint["request"] }>(
  sql: SqlClient.SqlClient,
  task: TaskRef,
  decode: (value: unknown) => T,
  renewRevision = false,
): WorkspaceTransferJournal<T> {
  return {
    async exclusive(id, run) {
      if (active.has(id)) throw new Error("Workspace transfer already active.");
      active.add(id);
      try {
        const [row] = await Effect.runPromise(sql<{ checkpoint: string; sequence: number }>`
          SELECT checkpoint,sequence FROM workspace_transfers WHERE transfer_id=${id} AND task_id=${task.taskId}`);
        let sequence = row?.sequence ?? 0;
        let current: T | undefined;
        if (row) {
          const saved = decode(JSON.parse(row.checkpoint));
          if (
            saved.request.taskId !== task.taskId ||
            saved.request.transferId !== id ||
            saved.request.revision > task.revision
          )
            throw new Error("Workspace transfer checkpoint binding mismatch.");
          // Only the revision may advance on restart. The coordinator compares every other
          // field and requires fresh authorization before any owner call or checkpoint save.
          current = renewRevision
            ? { ...saved, request: { ...saved.request, revision: task.revision } }
            : saved;
        }
        return await run(current, async (next) => {
          const value = decode(next);
          if (
            value.request.taskId !== task.taskId ||
            value.request.revision !== task.revision ||
            value.request.transferId !== id
          )
            throw new Error("Workspace transfer checkpoint binding mismatch.");
          const json = JSON.stringify(value);
          const changed = await Effect.runPromise(
            sequence === 0
              ? sql`INSERT INTO workspace_transfers(transfer_id,task_id,sequence,checkpoint)
              VALUES(${id},${task.taskId},1,${json}) ON CONFLICT DO NOTHING RETURNING sequence`
              : sql`UPDATE workspace_transfers SET sequence=sequence+1,checkpoint=${json},updated_at=unixepoch()
              WHERE transfer_id=${id} AND task_id=${task.taskId} AND sequence=${sequence} RETURNING sequence`,
          );
          if (!changed.length) throw new Error("Stale workspace transfer checkpoint.");
          sequence++;
        });
      } finally {
        active.delete(id);
      }
    },
  };
}
