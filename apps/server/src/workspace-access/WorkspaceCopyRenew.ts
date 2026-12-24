import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { copyIdentity, verifiedCopyPair } from "../transfer/WorkspaceTransfer.copyReplay.ts";
import { bindCheckpointOwners, matchesStream } from "../transfer/WorkspaceTransfer.copyStream.ts";
import {
  decodeWorkspaceCopyCheckpoint,
  makeWorkspaceCopyJournal,
  type WorkspaceCopyCheckpoint,
} from "../transfer/WorkspaceTransfer.journal.ts";
import type { WorkspaceCopyOwners } from "../transfer/WorkspaceTransfer.copyOwners.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import type { WorkspaceStart } from "./WorkspaceRequest.ts";
import { deny, snapshot } from "./WorkspaceTaskAccess.store.ts";
import type { Admission, Grant, Origin, Task } from "./WorkspaceTaskAccess.types.ts";
import { workspaceUserSegments } from "./WorkspaceTaskIntent.provenance.ts";

export const copyTransferId = (backendId: string, origin: Origin, turnId: string) =>
  createHash("sha256")
    .update(
      JSON.stringify([backendId, origin.threadId, origin.commandId, origin.sourceSequence, turnId]),
    )
    .digest("hex");

export const hasCopyGrant = (grants: readonly Grant[]) =>
  grants.some((g) => g.operation.startsWith("copy:"));

// A server-local capability for this single admission. A tool cannot request a
// renewal by supplying operation strings or a serialized checkpoint.
export interface WorkspaceCopyRenewal {
  readonly transferId: string;
}
interface CopyFacts {
  taskId: string;
  revision: number;
  turnId: string;
  sessionEpoch: string;
  origin: Origin;
  original: Origin;
  originalTurnId: string;
  checkpoint: WorkspaceCopyCheckpoint;
}
const verified = new WeakMap<WorkspaceCopyRenewal, CopyFacts>();

export function copyRenewalProof(
  request: WorkspaceStart,
  task: Task,
  originalTurnId: string,
  checkpoint: WorkspaceCopyCheckpoint,
) {
  const commands = workspaceUserSegments(request.start, request.history);
  const command = commands[0];
  const originalStart = request.history.find((event) => event.eventId === originalTurnId);
  if (
    !command ||
    commands.length !== 1 ||
    command.references?.length ||
    !/^continue[.!?]?$/iu.test(command.text.trim()) ||
    request.turnId !== request.start.eventId ||
    request.backendId !== task.backendId ||
    command.threadId !== task.threadId ||
    originalStart?.type !== "thread.turn-start-requested" ||
    originalStart.sequence >= command.sourceSequence ||
    checkpoint.phase !== "streaming"
  )
    return;
  const originals = workspaceUserSegments(originalStart, request.history);
  const original = originals[0];
  if (!original || originals.length !== 1 || original.threadId !== command.threadId) return;
  const proof = Object.freeze({
    transferId: copyTransferId(task.backendId, original, originalTurnId),
  });
  verified.set(proof, {
    taskId: task.taskId,
    revision: task.revision,
    turnId: request.turnId,
    sessionEpoch: request.sessionEpoch,
    origin: command,
    original,
    originalTurnId,
    checkpoint: structuredClone(checkpoint),
  });
  return proof;
}

// Preserve destination IDs and every physical/authority field. Only a transport
// incarnation (including its matching destination revision) may be substituted.
export function renewedCopyFile(before: Grant["destination"], observed: Grant["destination"]) {
  if (
    before.revision !== before.owner.bindingRevision ||
    observed.revision !== observed.owner.bindingRevision ||
    !Number.isSafeInteger(observed.revision) ||
    observed.revision < 1
  )
    return;
  const renewed = {
    ...before,
    revision: observed.revision,
    owner: { ...before.owner, bindingRevision: observed.revision },
  };
  return isDeepStrictEqual(renewed, { ...observed, id: before.id }) ? renewed : undefined;
}

type Continuation = Extract<Admission, { kind: "continue" }>;
// Runs in the admission transaction before advancing the task and replacing BOTH
// grants. Never use generic sameRenewableGrant for a copy or for exclusive create.
export const validateCopyRenewal = Effect.fn("WorkspaceCopy.validateRenewal")(function* (
  sql: SqlClient.SqlClient,
  task: Task,
  input: Continuation,
) {
  const proof = input.copyRenewal;
  const facts = proof && verified.get(proof);
  const read = task.grants.find((g) => g.operation.startsWith("copy:read:"));
  const create = task.grants.find((g) => g.operation.startsWith("copy:create:"));
  const [nextRead, nextCreate] = input.grants;
  if (
    !proof ||
    !facts ||
    task.assignmentId ||
    task.taskId !== facts.taskId ||
    task.revision !== facts.revision ||
    input.turnId !== facts.turnId ||
    input.sessionEpoch !== facts.sessionEpoch ||
    !isDeepStrictEqual(input.origin, facts.origin) ||
    !read ||
    !create ||
    !nextRead ||
    !nextCreate ||
    task.grants.length !== 2 ||
    input.grants.length !== 2 ||
    !renewedCopyFile(read.destination, nextRead.destination) ||
    !renewedCopyFile(create.destination, nextCreate.destination) ||
    read.destination.id !== nextRead.destination.id ||
    create.destination.id !== nextCreate.destination.id
  )
    return yield* deny("invalid copy continuation");
  verified.delete(proof);
  const { transferId } = proof;
  const { checkpoint } = facts;
  const prior = yield* Effect.try(() =>
    verifiedCopyPair({ transferId, source: read, destination: create }),
  );
  const renewed = yield* Effect.try(() =>
    verifiedCopyPair({ transferId, source: nextRead, destination: nextCreate }),
  );
  if (
    !isDeepStrictEqual(prior, [read, create]) ||
    !isDeepStrictEqual(renewed, input.grants) ||
    !matchesStream(task, transferId, prior, checkpoint)
  )
    return yield* deny("copy scope changed");
  const stored = yield* checkpointEvidence(sql, task, transferId, facts, prior);
  // Older pre-publication rows lack incarnation data. Pin the verified old
  // pair before replacing its grants, in the same admission transaction.
  if (checkpoint.phase === "streaming" && !checkpoint.ownerRevisions) {
    const pinned = JSON.stringify(bindCheckpointOwners(checkpoint, prior));
    const changed =
      yield* sql`UPDATE workspace_transfers SET checkpoint=${pinned},sequence=sequence+1,updated_at=unixepoch()
      WHERE task_id=${task.taskId} AND transfer_id=${transferId} AND checkpoint=${stored} RETURNING transfer_id`;
    if (!changed.length) return yield* deny("stale streaming checkpoint");
  }
});

const atRevision = (grant: Grant, bindingRevision: number) => ({
  destination: {
    ...grant.destination,
    revision: bindingRevision,
    owner: { ...grant.destination.owner, bindingRevision },
  },
});

// The current task can have newer transport incarnations than the last verified
// prefix. Recreate both original ordered grants, then verify the exact historical
// write snapshot AND its digest (which binds the historical read endpoint too).
const checkpointEvidence = Effect.fn("WorkspaceCopy.checkpointEvidence")(function* (
  sql: SqlClient.SqlClient,
  task: Task,
  transferId: string,
  facts: CopyFacts,
  grants: readonly [Grant, Grant],
) {
  const { checkpoint, original, originalTurnId } = facts;
  if (checkpoint.phase !== "streaming" || !matchesStream(task, transferId, grants, checkpoint))
    return yield* deny("invalid streaming checkpoint");
  const revision = checkpoint.request.revision;
  const pinned = checkpoint.ownerRevisions;
  const historical = pinned
    ? yield* Effect.try(() =>
        verifiedCopyPair({
          transferId,
          source: atRevision(grants[0], pinned.read),
          destination: atRevision(grants[1], pinned.create),
        }),
      )
    : grants;
  const identity = copyIdentity(transferId, historical[1], revision);
  const expected = yield* snapshot(historical[1]);
  // advance() marks all dispatched receipts unknown, including interrupted
  // streams. Only the exact locked streaming checkpoint above proves that the
  // write-ahead publishing boundary had not been reached for this revision.
  const [row] = yield* sql<{ checkpoint: string }>`SELECT w.checkpoint FROM workspace_transfers w
    JOIN workspace_task_turns t ON t.task_id=w.task_id
    JOIN workspace_task_receipts r ON r.task_id=w.task_id
    WHERE w.task_id=${task.taskId} AND w.transfer_id=${transferId}
      AND t.backend_id=${task.backendId} AND t.thread_id=${task.threadId} AND t.turn_id=${originalTurnId}
      AND t.command_id=${original.commandId} AND t.message_id=${original.messageId} AND t.segment_id=${String(original.sourceSequence)}
      AND r.invocation_id=${identity.invocationId} AND r.revision=${revision} AND r.snapshot=${expected} AND r.digest=${identity.digest}
      AND r.status IN ('failed','dispatched','unknown') AND r.result_id IS NULL`;
  if (
    !row ||
    !isDeepStrictEqual(
      yield* Effect.try(() => decodeWorkspaceCopyCheckpoint(JSON.parse(row.checkpoint))),
      checkpoint,
    )
  )
    return yield* deny("copy no longer resumable");
  return row.checkpoint;
});

// Preserve the trusted adjacency sequence, never a new grant. An unavailable or
// untrusted resolution is not an offline owner. Never suspend a possible publish.
export const suspendOfflineCopy = Effect.fn("WorkspaceCopy.suspendOffline")(function* (
  services: WorkspaceCopyOwners & {
    sql: SqlClient.SqlClient;
    resolver: typeof WorkspaceDestinationResolver.Service;
  },
  request: WorkspaceStart,
  task: Task,
  originalTurnId: string,
  transferId: string,
  grants: readonly [Grant, Grant],
  observedOffline = false,
) {
  const { resolver, sql, access, current } = services;
  let offline = observedOffline;
  for (const {
    destination: { owner },
  } of grants) {
    const id = owner.executionTargetId;
    const live = yield* resolver
      .resolveOwner({ executionTargetId: id })
      .pipe(Effect.catch((failure) => Effect.succeed(failure)));
    if (live === "offline") {
      offline = true;
      continue;
    }
    if (
      typeof live === "string" ||
      !isDeepStrictEqual({ ...owner, bindingRevision: live.bindingRevision }, live)
    )
      return false;
    const channel = current(id);
    if (!channel) offline = true;
    else if (!isDeepStrictEqual(channel.owner, live)) return false;
  }
  if (!offline || task.assignmentId || task.status === "pending") return false;
  return yield* Effect.tryPromise(() =>
    makeWorkspaceCopyJournal(sql, task).exclusive(transferId, async (checkpoint) => {
      if (!checkpoint) return false;
      const proof = copyRenewalProof(request, task, originalTurnId, checkpoint);
      const facts = proof && verified.get(proof);
      if (!facts || proof.transferId !== transferId) return false;
      await Effect.runPromise(checkpointEvidence(sql, task, transferId, facts, grants));
      await Effect.runPromise(access.transition(task, "suspended", facts.origin.turnSequence));
      return true;
    }),
  );
});
