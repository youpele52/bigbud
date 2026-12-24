import { publicationId, createEvidence } from "./WorkspacePublication.ts";
import { validTicket } from "./WorkspaceOwner.receipt.ts";
import * as Effect from "effect/Effect";
import { rootAuthority } from "./WorkspaceDiscovery.ts";
import { deny, present, snapshot, type Store } from "./WorkspaceTaskAccess.store.ts";
import type {
  Binding,
  Grant,
  Invocation,
  Outcome,
  Receipt,
  TaskRef,
} from "./WorkspaceTaskAccess.types.ts";

const key = (taskId: string, revision: number) => `${taskId}:${revision}`;

export function makeOperations({ sql, current, generation }: Store) {
  const transaction = sql.withTransaction;
  // Owner transports may observe this signal. The durable receipt, not cancellation,
  // determines whether an effect happened and whether it can be retried.
  const live = new Map<string, Map<string, AbortController>>();
  const liveRefs = new Map<string, TaskRef>();
  const cancel = (taskId: string, revision: number) => {
    const id = key(taskId, revision);
    const controllers = live.get(id);
    live.delete(id);
    liveRefs.delete(id);
    for (const controller of controllers?.values() ?? []) controller.abort();
  };
  const checkTurn = Effect.fn("WorkspaceTaskAccess.checkTurn")(function* (b: Binding) {
    const task = yield* current(b);
    if (
      task.status !== "active" ||
      !present(b.handle, b.nativeThreadId, b.nativeTurnId, b.sessionEpoch, b.turnId)
    )
      return yield* deny("inactive binding");
    const [turn] = yield* sql<{
      native_thread_id: string | null;
      native_turn_id: string | null;
    }>`SELECT native_thread_id,native_turn_id FROM workspace_task_turns
 WHERE task_id=${b.taskId} AND revision=${b.revision} AND handle=${b.handle} AND generation=${generation}
 AND turn_id=${b.turnId} AND session_epoch=${b.sessionEpoch}`;
    if (!turn) return yield* deny("wrong session or turn");
    return turn;
  });
  // Only the provider acknowledgement path may call bind. No inferred effective turn IDs.
  const bind = Effect.fn("WorkspaceTaskAccess.bind")(function* (b: Binding) {
    const turn = yield* checkTurn(b);
    if (turn.native_turn_id !== null) return yield* deny("already bound");
    const updated =
      yield* sql`UPDATE OR IGNORE workspace_task_turns SET native_thread_id=${b.nativeThreadId},native_turn_id=${b.nativeTurnId}
 WHERE handle=${b.handle} AND native_turn_id IS NULL RETURNING handle`;
    if (!updated.length) return yield* deny("reused native turn");
  }, transaction);
  const check = Effect.fn("WorkspaceTaskAccess.check")(function* (b: Binding, grant: Grant) {
    const turn = yield* checkTurn(b);
    if (turn.native_thread_id !== b.nativeThreadId || turn.native_turn_id !== b.nativeTurnId)
      return yield* deny("unacknowledged or foreign turn");
    const value = yield* snapshot(grant);
    const root = rootAuthority(grant);
    const authority = root === grant ? value : yield* snapshot(root);
    const rows =
      yield* sql`SELECT 1 FROM workspace_task_grants WHERE task_id=${b.taskId} AND snapshot=${authority}`;
    if (!rows.length) return yield* deny("outside grant");
    return value;
  });
  const authorize = (b: Binding, grant: Grant) => transaction(Effect.asVoid(check(b, grant)));
  const lookup = Effect.fn("WorkspaceTaskAccess.lookup")(function* (i: Invocation, value: string) {
    if (!present(i.invocationId, i.digest)) return yield* deny("missing invocation identity");
    const [row] = yield* sql<{
      digest: string;
      snapshot: string;
      revision: number;
      status: Receipt["status"];
      result_id: string | null;
    }>`
 SELECT r.* FROM workspace_task_receipts r JOIN workspace_tasks t USING(task_id)
 WHERE task_id=${i.taskId} AND invocation_id=${i.invocationId} AND backend_id=${i.backendId} AND thread_id=${i.threadId}`;
    if (row && (row.snapshot !== value || row.digest !== i.digest))
      return yield* deny("invocation mismatch");
    return row;
  });
  const reserve = Effect.fn("WorkspaceTaskAccess.reserve")(function* (i: Invocation) {
    const value = yield* check(i, i.grant);
    const row = yield* lookup(i, value);
    if (row) return { status: row.status, resultId: row.result_id } satisfies Receipt;
    yield* sql`INSERT INTO workspace_task_receipts(task_id,invocation_id,snapshot,digest,revision,status)
 VALUES(${i.taskId},${i.invocationId},${value},${i.digest},${i.revision},'reserved')`;
    return { status: "reserved", resultId: null } satisfies Receipt;
  }, transaction);
  // Only this successful CAS permits dispatch, never the state returned by reserve.
  const dispatch = Effect.fn("WorkspaceTaskAccess.dispatch")(function* (i: Invocation) {
    const value = yield* check(i, i.grant);
    const row = yield* lookup(i, value);
    if (row?.revision !== i.revision || row.status !== "reserved")
      return yield* deny("not dispatchable");
    const changed =
      yield* sql`UPDATE workspace_task_receipts SET status='dispatched',updated_at=unixepoch()
 WHERE task_id=${i.taskId} AND invocation_id=${i.invocationId} AND status='reserved' AND revision=${i.revision} RETURNING invocation_id`;
    if (!changed.length) return yield* deny("already dispatched");
    const id = key(i.taskId, i.revision);
    const controllers = live.get(id) ?? new Map<string, AbortController>();
    const controller = new AbortController();
    controllers.set(i.invocationId, controller);
    live.set(id, controllers);
    liveRefs.set(id, {
      backendId: i.backendId,
      threadId: i.threadId,
      taskId: i.taskId,
      revision: i.revision,
    });
    return controller.signal;
  }, transaction);
  const bindTicket = Effect.fn("WorkspaceTaskAccess.bindTicket")(function* (
    i: Invocation,
    ticket: string,
    version: string,
    size: number,
  ) {
    const value = yield* check(i, i.grant);
    if (
      !validTicket(ticket) ||
      !ticket.startsWith(`v2:${publicationId(i)}:`) ||
      !/^[a-f0-9]{64}$/u.test(version) ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > 67108864 ||
      !(i.grant.operation === "create" || i.grant.operation.startsWith("copy:create:"))
    )
      return yield* deny("invalid stage ticket");
    if (i.grant.operation === "create") {
      const expected = createEvidence(i.digest);
      if (!expected || expected.version !== version || expected.size !== size)
        return yield* deny("wrong create version");
    }
    // Never rebind an invocation to another handle, even after a crash. A
    // completed dispatch cannot register again, including after retirement.
    const inserted =
      yield* sql`INSERT INTO workspace_publication_tickets(task_id,invocation_id,revision,backend_id,snapshot,digest,ticket,version,size)
      SELECT task_id,invocation_id,revision,${i.backendId},snapshot,digest,${ticket},${version},${size} FROM workspace_task_receipts
      WHERE task_id=${i.taskId} AND invocation_id=${i.invocationId} AND revision=${i.revision} AND status='dispatched'
      AND snapshot=${value} AND digest=${i.digest} AND result_id IS NULL ON CONFLICT DO NOTHING RETURNING ticket`;
    if (inserted.length !== 1) return yield* deny("publication already bound");
  }, transaction);
  // Owner reconciliation can record a late result after revocation, never issue new authority.
  const settle = Effect.fn("WorkspaceTaskAccess.settle")(function* (
    i: Invocation,
    status: Outcome,
    resultId: string | null = null,
  ) {
    const row = yield* lookup(i, yield* snapshot(i.grant));
    if (row?.revision !== i.revision) return yield* deny("unknown receipt");
    if (row.status === status && row.result_id === resultId) return;
    if (
      row.status !== "dispatched" &&
      row.status !== "unknown" &&
      !(row.status === "reserved" && status === "failed" && resultId === null)
    )
      return yield* deny("invalid outcome transition");
    yield* sql`UPDATE workspace_task_receipts SET status=${status},result_id=${resultId},updated_at=unixepoch()
 WHERE task_id=${i.taskId} AND invocation_id=${i.invocationId}`;
    const id = key(i.taskId, i.revision);
    const controllers = live.get(id);
    controllers?.delete(i.invocationId);
    if (controllers?.size === 0) {
      live.delete(id);
      liveRefs.delete(id);
    }
  }, transaction);
  return { cancel, liveRefs, bind, authorize, reserve, dispatch, settle, bindTicket };
}
