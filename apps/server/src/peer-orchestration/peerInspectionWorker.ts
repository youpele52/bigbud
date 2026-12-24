import { randomUUID } from "node:crypto";
import { Effect, Option, Schema, Semaphore } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { PeerDispatchId, type PeerGrant } from "@bigbud/contracts/server/remotePeer.ts";
import {
  PeerInspectionReply,
  PeerReviewFinding,
  type PeerInspectionRequest,
} from "@bigbud/contracts/server/remotePeer.inspection.ts";
import { workspaceOwnerBinding } from "../workspace-access/WorkspaceOwner.lease.ts";
import { measurePeerFile } from "./peerInspection.measure.ts";
import { reviewPeerFile } from "./peerInspection.review.ts";
import {
  denied,
  inspectionAuthority,
  refusal,
  type InspectionAuthority,
  type InspectionWorker,
} from "./peerInspectionWorker.authority.ts";
import type { PeerWorkerRefusal } from "./peerWorker.status.ts";

interface Receipt {
  readonly grant_id: string;
  readonly digest: string;
  readonly ticket: string;
  readonly state: "prepared" | "claimed" | "consuming" | "result" | "acknowledged" | "cancelled";
  readonly expires_at: number;
  readonly result_id: string | null;
  readonly bytes: number | null;
  readonly finding: PeerReviewFinding | null;
}

const capacity = 128;
const isId = Schema.is(PeerDispatchId);
function resources() {
  return { permits: Semaphore.makeUnsafe(2), running: new Map<string, AbortController>() };
}
// Requests on different authenticated sockets for the same worker must share
// cancellation and admission limits. SQL, not this map, owns the read-once fence.
const workers = new WeakMap<SqlClient.SqlClient, ReturnType<typeof resources>>();

function reply(input: PeerInspectionRequest, row: Receipt): PeerInspectionReply {
  const { protocol, workerAuthorityId, dispatchId } = input;
  // Replaying an earlier phase returns its original acknowledgement, never
  // the observation from a later phase. Cancellation and uncertainty take priority.
  const state: PeerInspectionReply["state"] =
    row.state === "consuming"
      ? "uncertain"
      : row.state === "cancelled"
        ? "cancelled"
        : input.phase === "prepare"
          ? "prepared"
          : input.phase === "pickup"
            ? "claimed"
            : input.phase === "consume" && row.state === "acknowledged"
              ? "result"
              : row.state;
  const envelope = { protocol, workerAuthorityId, dispatchId, state, ticket: row.ticket };
  if (state === "result" || state === "acknowledged") {
    return PeerInspectionReply.make({
      ...envelope,
      ...(row.finding ? { finding: row.finding } : { bytes: row.bytes! }),
      resultId: row.result_id!,
    });
  }
  return PeerInspectionReply.make(envelope);
}

export function makePeerInspectionWorker(worker: InspectionWorker) {
  const { sql } = worker;
  const pool = workers.get(sql) ?? resources();
  workers.set(sql, pool);
  const load = Effect.fn("PeerInspectionWorker.load")(function* (authority: InspectionAuthority) {
    const { input, requestDigest, expires } = authority;
    const [row] =
      yield* sql<Receipt>`SELECT grant_id,digest,ticket,state,expires_at,result_id,bytes,finding
      FROM peer_scoped_inspections WHERE dispatch_id=${input.dispatchId}`;
    if (!row) return undefined;
    const completed = row.state === "result" || row.state === "acknowledged";
    if (
      row.grant_id !== input.grantId ||
      row.expires_at !== expires ||
      !isId(row.ticket) ||
      (input.phase !== "prepare" && input.ticket !== row.ticket) ||
      !row.digest.startsWith(`${requestDigest}:`) ||
      !/^[a-f0-9]{64}:[a-f0-9]{64}$/u.test(row.digest) ||
      !["prepared", "claimed", "consuming", "cancelled", "result", "acknowledged"].includes(
        row.state,
      ) ||
      (completed
        ? !isId(row.result_id) ||
          (worker.review
            ? row.bytes !== null || !Schema.is(PeerReviewFinding)(row.finding)
            : row.finding !== null ||
              row.bytes === null ||
              !Number.isSafeInteger(row.bytes) ||
              row.bytes < 0 ||
              row.bytes > 65536)
        : row.bytes !== null || row.finding !== null || row.result_id !== null)
    )
      return yield* denied;
    return row;
  });

  const cancel = Effect.fn("PeerInspectionWorker.cancel")(function* (
    authority: InspectionAuthority,
  ) {
    const { input } = authority;
    const row = yield* load(authority);
    if (!row || row.state === "acknowledged") return yield* denied;
    yield* authority.checkGrant;
    const updated =
      yield* sql`UPDATE peer_scoped_inspections SET state='cancelled',result_id=NULL,bytes=NULL,finding=NULL
      WHERE dispatch_id=${input.dispatchId} AND grant_id=${input.grantId} AND digest=${row.digest} AND ticket=${row.ticket}
      AND state<>'acknowledged' RETURNING dispatch_id`;
    if (!updated.length) return yield* denied;
    yield* sql.afterCommit(Effect.sync(() => pool.running.get(row.ticket)?.abort()));
    return reply(input, {
      ...row,
      state: "cancelled",
      result_id: null,
      bytes: null,
      finding: null,
    });
  }, sql.withTransaction);

  const claim = Effect.fn("PeerInspectionWorker.claim")(function* (
    authority: InspectionAuthority,
    digest: string,
  ) {
    const { input, expires } = authority;
    const { phase, dispatchId, grantId } = input;
    yield* authority.checkGrant;
    let row = yield* load(authority);
    if (!row && phase === "prepare") {
      // Validate the request lifetime BEFORE cleanup. An expired request can
      // never reopen its own dispatch once its bounded receipt has been pruned.
      yield* sql`DELETE FROM peer_scoped_inspections WHERE dispatch_id IN
        (SELECT dispatch_id FROM peer_scoped_inspections WHERE expires_at<=${Date.now()} ORDER BY expires_at LIMIT ${capacity})`;
      const created =
        yield* sql`INSERT INTO peer_scoped_inspections(dispatch_id,grant_id,digest,ticket,state,expires_at)
        SELECT ${dispatchId},${grantId},${digest},${randomUUID()},'prepared',${expires}
        WHERE (SELECT COUNT(*) FROM peer_scoped_inspections)<${capacity} RETURNING dispatch_id`;
      if (!created.length) return yield* denied;
      row = yield* load(authority);
    }
    if (!row || row.digest !== digest) return yield* denied;
    if (phase === "ack" && (!row.result_id || row.result_id !== input.resultId))
      return yield* denied;
    let next: Receipt["state"] | undefined;
    if (phase === "pickup" && row.state === "prepared") next = "claimed";
    if (phase === "consume" && row.state === "prepared") return yield* denied;
    if (phase === "consume" && row.state === "claimed") next = "consuming";
    if (phase === "ack" && row.state === "result") next = "acknowledged";
    if (!next) return { row, read: false };
    const changed =
      yield* sql`UPDATE peer_scoped_inspections SET state=${next} WHERE dispatch_id=${dispatchId}
      AND grant_id=${grantId} AND digest=${digest} AND ticket=${row.ticket} AND state=${row.state} RETURNING dispatch_id`;
    if (!changed.length) return yield* denied;
    return { row: { ...row, state: next }, read: next === "consuming" };
  }, sql.withTransaction);

  const execute = Effect.fn("PeerInspectionWorker.consume")(function* (
    authority: InspectionAuthority,
    row: Receipt,
    proof: Effect.Success<InspectionAuthority["inspect"]>,
  ) {
    const { input } = authority;
    const binding = workspaceOwnerBinding(proof.destination, { revision: 1, handle: row.ticket });
    const abort = new AbortController();
    const check = Effect.gen(function* () {
      if (abort.signal.aborted || !proof.current()) return yield* denied;
      const fresh = yield* authority.inspect;
      const held = yield* load(authority);
      if (
        !held ||
        held.state !== "consuming" ||
        held.digest !== proof.digest ||
        fresh.digest !== proof.digest ||
        fresh.connection !== proof.connection ||
        fresh.agentEpoch !== proof.agentEpoch ||
        !proof.current() ||
        abort.signal.aborted
      )
        return yield* denied;
      yield* authority.checkGrant;
      return {
        connection: proof.connection,
        agentEpoch: proof.agentEpoch,
        binding,
        leafIdentity: proof.leafIdentity,
      };
    });
    pool.running.set(row.ticket, abort);
    try {
      yield* check;
      const config = worker.review;
      const lifetime = AbortSignal.any([
        abort.signal,
        AbortSignal.timeout(Math.max(1, authority.expires - Date.now())),
      ]);
      // A grant can be revoked while the model is waiting for its final response,
      // with no further tool callback to force a check. Stop the private process.
      const watch = Effect.forever(
        Effect.sleep("250 millis").pipe(Effect.andThen(authority.checkGrant)),
      );
      const finding = config
        ? yield* Effect.raceFirst(
            Effect.tryPromise({
              try: (signal) =>
                reviewPeerFile(
                  config,
                  authority,
                  proof,
                  (deadline) => Effect.runPromise(check, { signal: deadline }),
                  AbortSignal.any([signal, lifetime]),
                ),
              catch: refusal,
            }),
            watch,
          )
        : null;
      const bytes = config
        ? null
        : yield* measurePeerFile(proof.destination, proof, lifetime).pipe(
            Effect.catch(() => Effect.succeed(null)),
          );
      if (bytes === null && !finding) return;
      yield* check;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* authority.checkGrant;
          if (!proof.current() || abort.signal.aborted) return yield* denied;
          yield* sql`UPDATE peer_scoped_inspections SET state='result',result_id=${randomUUID()},bytes=${bytes},finding=${finding}
          WHERE dispatch_id=${input.dispatchId} AND grant_id=${input.grantId} AND ticket=${row.ticket} AND digest=${proof.digest} AND state='consuming'`;
        }),
      );
    } finally {
      pool.running.delete(row.ticket);
    }
  });

  const inspect = Effect.fn("PeerInspectionWorker.inspect")(function* (
    authority: InspectionAuthority,
  ) {
    const { input } = authority;
    const existing = yield* load(authority);
    if (!existing && input.phase !== "prepare") return yield* denied;
    if (existing?.state === "cancelled" || existing?.state === "consuming") {
      if (input.phase === "ack") return yield* denied;
      yield* authority.checkGrant;
      return reply(input, existing);
    }
    const proof = yield* authority.inspect;
    if (!proof.current()) return yield* denied;
    const claimed = yield* claim(authority, proof.digest);
    // The consuming transition must commit independently of all descriptor I/O.
    if (claimed.read) yield* execute(authority, claimed.row, proof);
    const row = yield* load(authority);
    if (!row || row.digest !== proof.digest || !proof.current()) return yield* denied;
    if (row.state === "result" || row.state === "acknowledged") {
      const delivery = yield* authority.inspect;
      if (delivery.digest !== proof.digest || !proof.current()) return yield* denied;
    }
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* authority.checkGrant;
        const final = yield* load(authority);
        if (
          !final ||
          final.digest !== proof.digest ||
          !proof.current() ||
          (input.phase === "ack" && final.result_id !== input.resultId)
        )
          return yield* denied;
        return reply(input, final);
      }),
    );
  });

  return (
    grant: PeerGrant,
    input: PeerInspectionRequest,
  ): Effect.Effect<PeerInspectionReply, PeerWorkerRefusal> =>
    Effect.gen(function* () {
      if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) return yield* denied;
      const authority = yield* inspectionAuthority(worker, grant, input);
      // Never queue a cancellation behind the read it must interrupt.
      if (authority.input.phase === "cancel") return yield* cancel(authority);
      const result = yield* pool.permits.withPermitsIfAvailable(1)(inspect(authority));
      return Option.isSome(result) ? result.value : yield* denied;
    }).pipe(Effect.timeout("15 seconds"), Effect.mapError(refusal));
}
