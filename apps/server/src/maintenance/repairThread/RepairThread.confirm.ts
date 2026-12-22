import { randomUUID } from "node:crypto";
import { ThreadId, type TurnId } from "@bigbud/contracts/core/baseSchemas";
import * as Effect from "effect/Effect";
import { getOrchestrationThread } from "../../orchestration/Services/OrchestrationEngine.ts";
import { checkExternal } from "../external.ts";
import { activeVersionVerified } from "../health.ts";
import { fingerprint } from "../inventory.ts";
import { getSelected } from "../operations.ts";
import type { Owner } from "../owner.ts";
import { updatableTools, versionAtLeast } from "../tools.ts";
import { usesOwnCommand } from "../worker.ts";
import { enqueueOperation } from "../update/Operation.ts";
import { DAY_MS, operationStore, type Operation } from "../update/Operation.store.ts";
import { threadBusy } from "../update/Operation.usage.ts";
import { repairStore, type RepairIncident } from "./RepairThread.store.ts";

const run = Effect.runPromise;
/** A repair prompt that got no turn by then needs the user again. */
const START_LIMIT_MS = 60 * 60_000;
const needsAttention = new Set<RepairIncident["state"]>(["new", "presented", "blocked"]);

/** Notices when the user sent a prepared draft, or deleted the thread it became. */
async function followThread(owner: Owner, incident: RepairIncident) {
  const store = repairStore(owner.sql);
  const [thread] = await run(
    owner.sql<{ gone: number }>`SELECT deleted_at IS NOT NULL OR deleting_at IS NOT NULL AS gone
      FROM projection_threads WHERE thread_id=${incident.childId ?? incident.threadId}`,
  );
  if (!thread) return;
  if (incident.childId) {
    if (thread.gone) await run(store.unlink(incident));
    return;
  }
  if (!needsAttention.has(incident.state)) return;
  // Deleted before it was linked: its ID cannot be used again either.
  await run(thread.gone ? store.unlink(incident) : store.link(incident.id, incident.threadId));
}

const notVerified = ({ facts }: RepairIncident) =>
  facts.version
    ? "The expected version is not running yet."
    : "bigbud can’t confirm this older problem is fixed. Dismiss it once the tool works.";

/** Nobody knows which version a typed command should bring, so only running it can tell. */
const runAgain = "Choose Update now to run your command again and confirm that it works.";

const startedLongAgo = ({ sentAt }: RepairIncident) =>
  sentAt !== null && Date.now() - sentAt > START_LIMIT_MS;

/** The turn to check, once the repair thread is quiet and has not been checked for it before. */
async function finishedTurn(owner: Owner, incident: RepairIncident): Promise<TurnId | null> {
  if (!incident.childId) return null;
  const thread = await run(
    getOrchestrationThread(owner.orchestrationEngine, ThreadId.make(incident.childId)),
  );
  const turn = thread?.latestTurn;
  if (thread && !turn && incident.state === "repairing" && startedLongAgo(incident)) {
    const detail = "The repair thread has not started. Open it to see why.";
    await run(repairStore(owner.sql).keepOpen(incident.id, detail, null));
  }
  if (!thread || !turn || turn.state === "running" || threadBusy(thread)) return null;
  return turn.turnId === incident.checkedTurn ? null : turn.turnId;
}

/**
 * Verifies the tool the way an update does, and restarts its service if that still runs the old
 * version. It installs nothing and holds no chat, so the repair thread can keep working.
 */
async function verifyTool(owner: Owner, failed: Operation, incident: RepairIncident) {
  const now = Date.now();
  const service = updatableTools.get(failed.tool)?.service;
  const services = failed.services.length > 0 ? failed.services : service ? [service] : [];
  return enqueueOperation(owner, {
    ...failed,
    id: randomUUID(),
    state: "verifying",
    manual: true,
    plan: { ...failed.plan, repairOf: incident.id },
    changes: [],
    services,
    keepsOld: false,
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
  });
}

/** bigbud, managed Copilot and remote agents are verified by the version that really runs. */
async function ownVersionVerified(owner: Owner, incident: RepairIncident) {
  const { version } = incident.facts;
  if (!version) return false;
  const row = await getSelected(owner, incident.installationId);
  if (!row) return false;
  if (row.target) {
    const status = await owner.remote?.getStatus(row.target.executionTargetId).catch(() => null);
    return !!status?.currentVersion && versionAtLeast(status.currentVersion, version);
  }
  const { installed } = row.program;
  if (!installed || !versionAtLeast(installed, version)) return false;
  return activeVersionVerified(owner, row, installed);
}

/**
 * Incidents from before repair threads recorded no wanted version. Their tool is fixed when it
 * starts and its own release source has nothing newer.
 */
async function currentVersion(owner: Owner, incident: RepairIncident) {
  if (incident.facts.version || !updatableTools.has(incident.installationId)) return null;
  const row = await getSelected(owner, incident.installationId);
  if (!row) return null;
  const fresh = { ...row, program: { ...row.program } };
  await checkExternal(owner, fresh, true);
  return fresh.program.status === "Current" ? fresh.program.installed : null;
}

async function resolved(owner: Owner, incident: RepairIncident, version = incident.facts.version) {
  const { sql } = owner;
  await run(
    sql.withTransaction(
      Effect.gen(function* () {
        if ((yield* repairStore(sql).resolve(incident.id)).length === 0) return;
        yield* owner.events.publish({
          id: fingerprint("repaired", incident.id),
          installationId: incident.installationId,
          timestamp: Date.now(),
          type: "success",
          title: "Problem fixed",
          description: `bigbud verified version ${version}.`,
        });
      }),
    ),
  );
}

/**
 * Follows every open incident. The agent's own word never closes one: only the version bigbud
 * finds installed does.
 */
export async function followRepairs(owner: Owner) {
  const store = repairStore(owner.sql);
  for (const incident of await run(store.open)) await followThread(owner, incident);
  for (const incident of await run(store.open)) {
    const failed = await run(operationStore(owner.sql).load(incident.id));
    if (!failed && !incident.installationId.startsWith("remote:")) {
      // These can also become healthy without a thread, for example after bigbud restarts.
      if (await ownVersionVerified(owner, incident)) {
        await resolved(owner, incident);
        continue;
      }
    }
    const turnId = await finishedTurn(owner, incident);
    if (!turnId) continue;
    if (failed && usesOwnCommand(failed.plan.proof))
      await run(store.keepOpen(incident.id, runAgain, turnId));
    else if (failed) {
      if (!(await verifyTool(owner, failed, incident))) continue;
      await run(
        owner.sql`UPDATE maintenance_incidents SET checked_turn=${turnId} WHERE id=${incident.id}`,
      );
    } else if (
      incident.installationId.startsWith("remote:") &&
      (await ownVersionVerified(owner, incident))
    )
      await resolved(owner, incident);
    else {
      const current = await currentVersion(owner, incident).catch(() => null);
      if (current) await resolved(owner, incident, current);
      else await run(store.keepOpen(incident.id, notVerified(incident), turnId));
    }
  }
}
