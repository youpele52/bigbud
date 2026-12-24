import { profiles, protocolFocus, allowsFinding } from "./peerInspection.profile.ts";
import { createHash, randomUUID } from "node:crypto";
import { Effect, Schema } from "effect";
import {
  PeerInspectionReply,
  type PeerReviewFinding,
  PeerInspectionRequest,
} from "@bigbud/contracts/server/remotePeer.inspection.ts";
import type { PeerPairing } from "@bigbud/contracts/server/remotePeer.pairing.ts";
import type { PeerTransport } from "../orchestration-tools/peerDispatch.transport.ts";
import { inspectionIntent, type ScopedPair } from "./peerScopedInspection.authority.ts";
import { sshHostKeyFingerprint } from "./peerCoordinator.transport.ts";
import { PeerWorkerRefusal } from "./peerWorker.status.ts";

interface Dispatch {
  dispatch_id: string;
  thread_id: string;
  turn_id: string;
  binding: string;
  pairing_id: string;
  pairing_digest: string;
  request_json: string;
  expires_at: number;
  ticket: string | null;
  state: "pending" | "prepared" | "claimed" | "result" | "revoking" | "cancelled" | "acknowledged";
  result_id: string | null;
  bytes: number | null;
  finding: PeerReviewFinding | null;
}
const refuse = () =>
  PeerWorkerRefusal.of(
    "action-not-allowed",
    "The paired inspection is unavailable or has changed. No provider fallback is permitted.",
  );
const strict = { onExcessProperty: "error" } as const;
const decode = Schema.decodeUnknownSync(PeerInspectionReply);
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const bounded = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(Effect.timeout("25 seconds"), Effect.mapError(refuse));

// The only caller-supplied selector is an existing trusted turn ID. Neither
// file names nor dispatch IDs supplied by an agent are evidence of intent.
export function makePeerInspectionCoordinator(
  coordinator: ScopedPair["coordinator"],
  transport: PeerTransport,
) {
  const { sql, threadId, authorityId } = coordinator;
  const load = Effect.fn("peerInspection.load")(function* (turnId: string) {
    const [row] =
      yield* sql<Dispatch>`SELECT * FROM peer_inspection_dispatches WHERE thread_id=${threadId} AND turn_id=${turnId}`;
    if (!row || row.expires_at <= Date.now()) return yield* refuse();
    return row;
  });
  const proof = Effect.fn("peerInspection.proof")(function* (turnId: string) {
    if (process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1") return yield* refuse();
    const intent = yield* inspectionIntent({ coordinator }, true);
    const now = Date.now();
    if (intent.turnId !== turnId || intent.at > now || intent.at + 60000 <= now)
      return yield* refuse();
    const peers = (yield* coordinator.pairings.list()).filter((p) =>
      [p.label, p.host, p.workerAuthorityId].includes(intent.host),
    );
    const peer = peers[0];
    if (
      !peer?.grantId ||
      peers.length !== 1 ||
      peer.workerAuthorityId === authorityId ||
      peer.grantRevokedAt !== null ||
      !peer.grantRecordedAt ||
      !(Date.parse(peer.grantRecordedAt) <= intent.at) ||
      !(Date.parse(peer.hostKeyConfirmedAt) <= intent.at) ||
      peer.provider !== "codex" ||
      peer.runtimeMode !== "approval-required" ||
      sshHostKeyFingerprint(peer.pinnedHostKey) !== peer.hostKeyFingerprint
    )
      return yield* refuse();
    const base = {
      protocol: intent.focus ? profiles[intent.focus].protocol : ("scoped-size-v1" as const),
      workerAuthorityId: peer.workerAuthorityId,
      coordinatorThreadId: threadId,
      grantId: peer.grantId,
      project: intent.project,
      workspaceRoot: peer.workspaceRoot,
      leaf: intent.leaf,
      issuedAt: intent.at,
    };
    return { peer, base, binding: digest([authorityId, coordinator.backendId, intent, peer]) };
  });
  const reserve = Effect.fn("peerInspection.reserve")(function* (turnId: string) {
    const { base, binding, peer } = yield* proof(turnId);
    const request = { ...base, dispatchId: randomUUID(), phase: "prepare" as const };
    if (!Schema.is(PeerInspectionRequest)(request)) return yield* refuse();
    yield* sql`DELETE FROM peer_inspection_dispatches WHERE expires_at<=${Date.now()}`;
    yield* sql`INSERT INTO peer_inspection_dispatches(dispatch_id,thread_id,turn_id,pairing_id,pairing_digest,binding,request_json,expires_at,state)
   SELECT ${request.dispatchId},${threadId},${turnId},${peer.pairingId},${digest(peer)},${binding},${JSON.stringify(request)},${base.issuedAt + 60000},'pending'
   WHERE (SELECT COUNT(*) FROM peer_inspection_dispatches)<128 ON CONFLICT(thread_id,turn_id) DO NOTHING`;
    const row = yield* load(turnId);
    if (row.binding !== binding) return yield* refuse();
    return row;
  }, sql.withTransaction);
  const check = Effect.fn("peerInspection.check")(function* (row: Dispatch) {
    const { base, peer, binding } = yield* proof(row.turn_id);
    const latest = yield* load(row.turn_id);
    if (
      row.binding !== binding ||
      latest.binding !== binding ||
      latest.dispatch_id !== row.dispatch_id ||
      latest.state === "revoking" ||
      latest.state === "cancelled" ||
      row.request_json !==
        JSON.stringify({ ...base, dispatchId: row.dispatch_id, phase: "prepare" })
    )
      return yield* refuse();
    return peer;
  });
  const exchange = Effect.fn("peerInspection.exchange")(function* (
    row: Dispatch,
    pairing: PeerPairing,
    phase: PeerInspectionRequest["phase"],
  ) {
    const body: PeerInspectionRequest = yield* Effect.try(() =>
      Schema.decodeUnknownSync(PeerInspectionRequest)(
        {
          ...JSON.parse(row.request_json),
          phase,
          ...(row.ticket ? { ticket: row.ticket } : {}),
          ...(phase === "ack" ? { resultId: row.result_id } : {}),
        },
        strict,
      ),
    );
    if (
      body.dispatchId !== row.dispatch_id ||
      body.workerAuthorityId !== pairing.workerAuthorityId ||
      body.grantId !== pairing.grantId ||
      body.coordinatorThreadId !== threadId ||
      body.workspaceRoot !== pairing.workspaceRoot ||
      body.issuedAt + 60000 !== row.expires_at ||
      Date.now() >= row.expires_at
    )
      return yield* refuse();
    const response = yield* Effect.tryPromise((signal) =>
      transport.request({
        pairing,
        action: phase === "ack" ? "status" : phase === "cancel" ? "cancel" : "delegate",
        body,
        signal,
        deadlineMs: Math.min(12000, Math.max(1, row.expires_at - Date.now())),
      }),
    );
    if (response._tag !== "ok") return yield* refuse();
    const reply = yield* Effect.try(() => decode(response.body, strict));
    if (
      reply.protocol !== body.protocol ||
      (reply.finding !== undefined && !allowsFinding(body.protocol, reply.finding)) ||
      reply.dispatchId !== row.dispatch_id ||
      reply.workerAuthorityId !== body.workerAuthorityId ||
      (row.ticket && reply.ticket !== row.ticket) ||
      Date.now() >= row.expires_at
    )
      return yield* refuse();
    return reply;
  });
  // Commit a local revocation before contacting the worker. A lost cancellation
  // reply leaves a durable revoking row; no subsequent pickup can clear it.
  const cancel = Effect.fn("peerInspection.cancel")(function* (turnId: string) {
    yield* sql`UPDATE peer_inspection_dispatches SET state='revoking' WHERE thread_id=${threadId} AND turn_id=${turnId} AND state NOT IN ('acknowledged','cancelled')`;
    const row = yield* load(turnId);
    if (row.state === "cancelled") return;
    if (row.state !== "revoking") return yield* refuse();
    if (row.ticket) {
      const peer = yield* coordinator.pairings.get(row.pairing_id);
      if (
        !peer ||
        digest(peer) !== row.pairing_digest ||
        peer.grantRevokedAt ||
        peer.hostKeyFingerprint !== sshHostKeyFingerprint(peer.pinnedHostKey)
      )
        return yield* refuse();
      const reply = yield* exchange(row, peer, "cancel");
      if (reply.state !== "cancelled") return yield* refuse();
    }
    yield* sql`UPDATE peer_inspection_dispatches SET state='cancelled' WHERE dispatch_id=${row.dispatch_id} AND state='revoking'`;
  }, bounded);
  const advance = Effect.fn("peerInspection.advance")(function* (
    turnId: string,
    phase: "prepare" | "pickup" | "consume" | "ack",
  ) {
    const row = phase === "prepare" ? yield* reserve(turnId) : yield* load(turnId);
    const peer = yield* check(row);
    const before = { prepare: "pending", pickup: "prepared", consume: "claimed", ack: "result" }[
      phase
    ];
    const after = {
      prepare: "prepared",
      pickup: "claimed",
      consume: "result",
      ack: "acknowledged",
    }[phase];
    if (row.state !== before) {
      if (row.state === after || row.state === "acknowledged") return row;
      return yield* refuse();
    }
    const reply = yield* exchange(row, peer, phase);
    if (reply.state !== after) return yield* refuse();
    const result = phase === "consume" || phase === "ack";
    const review = !!protocolFocus(reply.protocol);
    if (
      result
        ? !reply.resultId ||
          (review
            ? !reply.finding || reply.bytes !== undefined
            : reply.bytes === undefined || reply.finding !== undefined)
        : reply.resultId !== undefined || reply.bytes !== undefined || reply.finding !== undefined
    )
      return yield* refuse();
    if (
      phase === "ack" &&
      (reply.resultId !== row.result_id ||
        (reply.bytes ?? null) !== row.bytes ||
        (reply.finding ?? null) !== row.finding)
    )
      return yield* refuse();
    yield* check(row);
    const updated =
      yield* sql<Dispatch>`UPDATE peer_inspection_dispatches SET state=${after},ticket=${reply.ticket},result_id=${reply.resultId ?? null},bytes=${reply.bytes ?? null},finding=${reply.finding ?? null}
    WHERE dispatch_id=${row.dispatch_id} AND state=${before} AND binding=${row.binding} AND expires_at>${Date.now()} RETURNING *`;
    const current = updated[0] ?? (yield* load(turnId));
    if (
      current.state !== after ||
      current.ticket !== reply.ticket ||
      current.result_id !== (reply.resultId ?? null) ||
      current.bytes !== (reply.bytes ?? null) ||
      current.finding !== (reply.finding ?? null)
    )
      return yield* refuse();
    return current;
  }, bounded);
  const run = Effect.fn("peerInspection.run")(function* (turnId: string) {
    let row = yield* reserve(turnId);
    // A previous acknowledgement is not proof the grant is still valid.
    if (row.state === "acknowledged") {
      const reply = yield* exchange(row, yield* check(row), "ack");
      if (
        reply.state !== "acknowledged" ||
        reply.resultId !== row.result_id ||
        (reply.bytes ?? null) !== row.bytes ||
        (reply.finding ?? null) !== row.finding
      )
        return yield* refuse();
    }
    for (const [state, phase] of [
      ["pending", "prepare"],
      ["prepared", "pickup"],
      ["claimed", "consume"],
      ["result", "ack"],
    ] as const) {
      if (row.state === state) row = yield* advance(turnId, phase);
    }
    yield* check(row);
    if (
      row.state !== "acknowledged" ||
      !row.result_id ||
      (row.bytes === null) === (row.finding === null)
    )
      return yield* refuse();
    return {
      dispatchId: row.dispatch_id,
      resultId: row.result_id,
      ...(row.finding
        ? { finding: row.finding, focus: (yield* proof(turnId)).base.protocol }
        : { bytes: row.bytes! }),
    };
  }, bounded);
  return {
    run,
    cancel,
    prepare: (id: string) => advance(id, "prepare").pipe(Effect.asVoid),
    pickup: (id: string) => advance(id, "pickup").pipe(Effect.asVoid),
  };
}
