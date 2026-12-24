import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Effect, Option, Semaphore } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { stableThreadToolId } from "../orchestration-tools/ThreadOrchestrationTools.origins.ts";
import type { PeerChildRepositoryShape } from "../persistence/Services/PeerChildren.ts";
import { measurePeerFile } from "./peerInspection.measure.ts";

import { peerCommandId, PeerWorkerRefusal } from "./peerWorker.status.ts";
import {
  denied,
  inspectAuthority,
  type ScopedPair,
  verifyParent,
} from "./peerScopedInspection.authority.ts";

// Private local qualification lane only. No HTTP, relay, model or generic peer
// delegate handler can supply an authority, select an operation or start a thread.
interface Pair extends ScopedPair {
  readonly worker: ScopedPair["worker"] & {
    readonly sql: SqlClient.SqlClient;
    readonly children: Pick<PeerChildRepositoryShape, "claim" | "findForGrant">;
  };
}
const operation = "peer-inspect";
const refuse = () =>
  PeerWorkerRefusal.of("action-not-allowed", "Scoped peer inspection unavailable");

function capacity() {
  return { permits: Semaphore.makeUnsafe(2), running: new Map<string, AbortController>() };
}
const workers = new WeakMap<SqlClient.SqlClient, ReturnType<typeof capacity>>();

export function makeScopedPeerInspection(pair: Pair) {
  const { coordinator, worker, channel } = pair;
  const { authorityId, backendId, threadId, access } = coordinator;
  const owner = workers.get(worker.sql) ?? capacity();
  workers.set(worker.sql, owner);
  const { permits, running } = owner;
  // Refuse excess work rather than accumulating a queue of expiring grants.
  const bounded = <A, E>(work: Effect.Effect<A, E>) =>
    permits
      .withPermitsIfAvailable(1)(work)
      .pipe(
        Effect.flatMap((result) => (Option.isSome(result) ? Effect.succeed(result.value) : denied)),
        Effect.timeout("15 seconds"),
        Effect.mapError(refuse),
      );

  // One explicit worker for one verified origin. WorkspaceTaskAccess provides
  // the durable, origin-unique reservation. Nothing is enqueued for native pickup.
  const reserve = Effect.fn("peerScopedInspection.reserve")(function* (turnId: string) {
    const prior = yield* access.findOpen({ backendId, threadId });
    if (
      prior &&
      (prior.task.assignmentId ||
        prior.task.status !== "active" ||
        prior.task.grants[0]?.operation !== operation)
    )
      return yield* denied;
    const { request, destination, current } = yield* inspectAuthority(pair, {
      turnId,
      frozen: prior?.task.grants[0]?.destination,
    });
    if (turnId !== request.turnId || !current()) return yield* denied;
    const task =
      prior?.task ??
      (yield* access.admit({
        kind: "new",
        backendId,
        threadId,
        sessionEpoch: "private-peer-v1",
        turnId,
        origin: request.origin,
        grants: [{ destination, operation }],
      }));
    yield* verifyParent(pair, task.taskId);
    return task.taskId;
  }, bounded);

  // The target atomically claims the original dispatch before inspecting any bytes.
  // Null start means no provider prompt and no entry in the ordinary starter sweep.
  // A crash after claim is uncertain: never run the read again. This prototype
  // refuses a full receipt budget rather than evicting an outstanding fence.
  const claim = Effect.fn("peerScopedInspection.claim")(function* (
    proof: Effect.Success<ReturnType<typeof verifyParent>>,
  ) {
    const { task, grantId, frozen, request } = proof;
    const commandId = peerCommandId(authorityId, task.taskId);
    const workerId = stableThreadToolId("scoped-inspector", commandId);
    const requestDigest = createHash("sha256")
      .update(JSON.stringify([commandId, task.revision, threadId, frozen]))
      .digest("hex");
    const existing = yield* worker.children.findForGrant(grantId, commandId);
    if (!existing) {
      const rows =
        yield* worker.sql`SELECT 1 FROM peer_children WHERE child_thread_id GLOB 'scoped-inspector:*' LIMIT 128`;
      if (rows.length >= 128) return yield* denied;
    }
    const { child, joined } = yield* worker.children.claim({
      commandId,
      dispatchId: task.taskId,
      coordinatorAuthorityId: authorityId,
      grantId,
      childThreadId: workerId,
      requestDigest,
      workspaceRoot: frozen.destination.canonicalRoot,
      provider: "codex",
      createdAt: new Date(request.at).toISOString(),
      start: null,
    });
    if (
      child.start !== null ||
      child.childThreadId !== workerId ||
      child.cancelRequestedAt !== null ||
      child.startFailure ||
      child.startCompletedAt !== null ||
      child.workspaceRoot !== frozen.destination.canonicalRoot ||
      child.provider !== "codex" ||
      child.requestDigest !== requestDigest ||
      child.coordinatorAuthorityId !== authorityId ||
      child.dispatchId !== task.taskId ||
      child.grantId !== grantId
    )
      return yield* denied;
    return { child, joined };
  }, worker.sql.withTransaction);

  const inspect = Effect.fn("peerScopedInspection.pickup")(function* (id: string) {
    const proof = yield* verifyParent(pair, id);
    const { live, destination, grantId } = proof;
    const { leafIdentity } = destination;
    if (!leafIdentity || !proof.current()) return yield* denied;
    const { child, joined } = yield* claim(proof);
    if (joined) return { status: "already-claimed" as const, assignmentId: id };
    const abort = new AbortController();
    const check = Effect.gen(function* () {
      if (!proof.current() || abort.signal.aborted) return yield* denied;
      const next = yield* verifyParent(pair, id);
      if (
        next.live !== live ||
        !isDeepStrictEqual(next.destination, destination) ||
        !isDeepStrictEqual(next.frozen, proof.frozen) ||
        !isDeepStrictEqual(yield* worker.children.findForGrant(grantId, child.commandId), child) ||
        !proof.current() ||
        abort.signal.aborted
      )
        return yield* denied;
    });
    running.set(child.commandId, abort);
    try {
      yield* check;
      const bytes = yield* measurePeerFile(
        destination,
        { ...live, current: proof.current },
        AbortSignal.any([
          abort.signal,
          channel.signal,
          AbortSignal.timeout(Math.max(1, proof.expires - pair.now())),
        ]),
      );
      yield* check;
      return { status: "measured" as const, assignmentId: id, bytes };
    } finally {
      running.delete(child.commandId);
    }
  });
  const pickup = (id: string) => bounded(inspect(id));

  // Revocation is a coordinator-side fence, not a request to interrupt a
  // recipient's provider. It works even after the paired channel has closed.
  const cancel = Effect.fn("peerScopedInspection.cancel")(function* (id: string) {
    const task = yield* access.inspect({ backendId, threadId, taskId: id });
    if (task.assignmentId || task.grants.length !== 1 || task.grants[0]?.operation !== operation)
      return yield* denied;
    if (task.status !== "revoked") yield* access.revoke(task);
    running.get(peerCommandId(authorityId, id))?.abort();
  }, Effect.mapError(refuse));
  return { reserve, pickup, cancel };
}
