import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import type { DeliveryHandler, DeliveryOutcome } from "../../delivery/dispatcher.ts";
import { maintenanceOwner } from "../events.ts";
import type { Installation } from "../inventory.ts";
import type { Owner } from "../owner.ts";
import { installing, snapshotting, verifying } from "./Operation.install.ts";
import { cancel, expire, fail, failure } from "./Operation.outcome.ts";
import { previewing, rechecking, refreshing, waitingForTool } from "./Operation.prepare.ts";
import { reconnecting, restartingService } from "./Operation.service.ts";
import { DAY_MS, isFinished, operationStore, type Operation } from "./Operation.store.ts";
import type { Turn } from "./Operation.steps.ts";
import { status, usesOwnCommand } from "../worker.ts";

const run = Effect.runPromise;
export const operationJobId = (id: string) => `operation:${id}`;
const jobKind = "operation";
const MAX_AUTOMATIC_FAILURES = 3;
/** Unanswered tries, a minute apart, before an update that installed nothing ends. */
const MAX_LOST_BEFORE_INSTALL = 10;
/** More, because an installer nobody can ask about may still be running. */
const MAX_LOST_AFTER_INSTALL = 60;

const states: Partial<Record<Operation["state"], (turn: Turn) => Promise<DeliveryOutcome>>> = {
  refreshing,
  previewing,
  needs_approval: async () => "deferred",
  waiting_for_tool: waitingForTool,
  rechecking,
  snapshotting,
  installing,
  verifying,
  restarting_service: restartingService,
  reconnecting,
};
/** Nothing has been installed yet in these states, so the user can still cancel. */
const cancellable = new Set<Operation["state"]>([
  "refreshing",
  "previewing",
  "needs_approval",
  "waiting_for_tool",
  "rechecking",
  "snapshotting",
]);
export const canCancel = (operation: Operation) =>
  cancellable.has(operation.state) && !operation.cancelRequested;

/** A version that failed its health check, or kept failing, is left to the user. */
async function automaticAllowed(owner: Owner, tool: string, version: string, own: boolean) {
  const [incident] = await run(owner.sql`SELECT 1 FROM maintenance_incidents
    WHERE installation=${tool} AND state NOT IN ('dismissed','cancelled','resolved') LIMIT 1`);
  if (incident) return false;
  // A user's own command names no version. It runs once per interval, whatever happened last time.
  if (own) return true;
  const previous = await run(operationStore(owner.sql).forVersion(tool, version));
  const failed = previous.filter((operation) => operation.state === "failed");
  return (
    failed.length < MAX_AUTOMATIC_FAILURES &&
    !failed.some((operation) => operation.failure?.stage === "verify") &&
    !previous.some((operation) => operation.state === "cancelled")
  );
}

/** Starts preparing one update. Nothing is installed, and no chat waits, until it is approved. */
export async function startOperation(owner: Owner, row: Installation, manual: boolean) {
  const { external, program, evidence } = row;
  if (!external || owner.writesStopped?.()) return;
  const own = usesOwnCommand(external.proof);
  if (!program.path && !own) return;
  const { version } = external.candidate;
  if (!manual && !(await automaticAllowed(owner, program.id, version, own))) return;
  const now = Date.now();
  const operation: Operation = {
    id: randomUUID(),
    tool: program.id,
    state: "refreshing",
    version,
    manual,
    plan: {
      ...external,
      name: program.name,
      path: program.path ?? "",
      evidence,
      installed: program.installed,
    },
    changes: [],
    services: [],
    servicesShared: false,
    keepsOld: false,
    digest: null,
    approvedDigest: null,
    approvalExpires: null,
    cancelRequested: false,
    held: null,
    waiting: [],
    attempt: 1,
    stepStarted: null,
    restore: false,
    failure: null,
    created: now,
    updated: now,
    expires: now + DAY_MS,
  };
  await enqueueOperation(owner, operation);
}

/** One active update per tool, enforced by the database as well. Returns whether it was queued. */
export const enqueueOperation = (owner: Owner, operation: Operation) =>
  run(
    owner.sql.withTransaction(
      Effect.gen(function* () {
        const store = operationStore(owner.sql);
        if ((yield* store.active).some((other) => other.tool === operation.tool)) return false;
        yield* store.insert(operation);
        yield* owner.events.store.enqueue(
          operationJobId(operation.id),
          jobKind,
          JSON.stringify({ id: operation.id }),
          Date.now(),
        );
        return true;
      }),
    ),
  );

const wake = (owner: Owner, id: string) =>
  owner.sql`UPDATE delivery_jobs SET due=${Date.now()}
    WHERE owner=${maintenanceOwner} AND id=${operationJobId(id)} AND state='ready'`;

/** Accepts exactly the change list the user saw. A newer list needs a new decision. */
export async function approveOperation(owner: Owner, id: string, digest: string) {
  const store = operationStore(owner.sql);
  const operation = await run(store.load(id));
  if (
    operation?.state !== "needs_approval" ||
    operation.digest !== digest ||
    (operation.approvalExpires ?? 0) <= Date.now()
  )
    throw new Error("This update changed. Review it again.");
  const approved = await run(
    store.update(operation, {
      state: "waiting_for_tool",
      approvedDigest: digest,
      approvalExpires: null,
      expires: Date.now() + DAY_MS,
    }),
  );
  if (!approved) throw new Error("This update changed. Review it again.");
  await run(wake(owner, id));
}

export async function cancelOperation(owner: Owner, id: string) {
  const store = operationStore(owner.sql);
  const operation = await run(store.load(id));
  if (!operation || !canCancel(operation))
    throw new Error("This update can no longer be cancelled.");
  if (!(await run(store.update(operation, { cancelRequested: true }))))
    throw new Error("The update moved on. Try again.");
  await run(wake(owner, id));
}

const turnFor = (owner: Owner, operation: Operation): Turn => ({
  owner,
  operation,
  move: async (patch) => {
    await run(operationStore(owner.sql).update(operation, patch));
    return "polling";
  },
});

async function advance(owner: Owner, operation: Operation): Promise<DeliveryOutcome> {
  const turn = turnFor(owner, operation);
  if (cancellable.has(operation.state)) {
    const expired =
      operation.state === "needs_approval"
        ? (operation.approvalExpires ?? 0) <= Date.now()
        : operation.expires <= Date.now();
    if (operation.cancelRequested || expired) {
      // A running step is never interrupted; cancelling takes effect when it ends. Without an
      // answer it is safe to end as well: no installer has been started in these states.
      const current = await status(owner.installer, operation.id).catch(() => null);
      if (current?.state === "running") return "polling";
      return operation.cancelRequested ? cancel(turn) : expire(turn);
    }
  }
  return (await states[operation.state]?.(turn)) ?? "permanent_failure";
}

/** Ends an update that got no answer for too long, so its chats never wait forever. */
async function endLost(owner: Owner, operation: Operation, tries: number) {
  const untouched = cancellable.has(operation.state);
  // Tries are counted, not minutes, so a sleeping computer does not use them up.
  if (tries < (untouched ? MAX_LOST_BEFORE_INSTALL : MAX_LOST_AFTER_INSTALL)) return "deferred";
  return fail(
    turnFor(owner, operation),
    failure("worker_unavailable", untouched ? "recheck" : "verify"),
    untouched
      ? "bigbud’s update helper stopped answering. Nothing was installed."
      : "bigbud lost contact with the installer and can’t tell how it ended.",
  );
}

/** Each delivery makes one transition or one status read, so other maintenance work keeps moving. */
export function operationHandler(owner: Owner): DeliveryHandler {
  const lost = new Map<string, number>();
  const handler: DeliveryHandler = async (job, valid) => {
    const { id } = JSON.parse(job.payload) as { id: string };
    const operation = await run(operationStore(owner.sql).load(id));
    if (!operation || isFinished(operation)) return "delivered";
    if (!(await valid())) return "deferred";
    // A lost worker or source says nothing about the installer; the journal is asked again.
    try {
      const outcome = await advance(owner, operation);
      lost.delete(id);
      return outcome;
    } catch {
      const tries = (lost.get(id) ?? 0) + 1;
      lost.set(id, tries);
      const outcome = await endLost(owner, operation, tries).catch(() => "deferred" as const);
      if (outcome !== "deferred") lost.delete(id);
      return outcome;
    }
  };
  return handler;
}
