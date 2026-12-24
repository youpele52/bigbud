import * as Effect from "effect/Effect";
import type { DeliveryOutcome } from "../../delivery/dispatcher.ts";
import type { MaintenanceNotice } from "@bigbud/contracts/server/maintenance.ts";
import { acknowledge, unknownVersion, usesOwnCommand, type StepFailure } from "../worker.ts";
import { repairStore } from "../repairThread/RepairThread.store.ts";
import { operationStore, type Operation, type OperationPatch } from "./Operation.store.ts";
import type { Turn } from "./Operation.steps.ts";

/** Stages before anything was installed. */
const preparing = new Set(["refresh", "preview", "recheck", "snapshot", "preflight"]);

type Ending = Pick<MaintenanceNotice, "type" | "title" | "description">;

/**
 * Ends one update. The result, its notice and any incident commit together; only then is the
 * hold released, so waiting messages are never sent into a half-recorded outcome.
 */
async function finish(
  turn: Turn,
  patch: OperationPatch,
  /** Null when nobody asked and there is nothing to tell. */
  ending: Ending | null,
  keepOutput: boolean,
): Promise<DeliveryOutcome> {
  const { owner, operation } = turn;
  const { plan } = operation;
  const failure = patch.failure ?? null;
  const notice = ending && {
    id: operation.id,
    installationId: operation.tool,
    timestamp: Date.now(),
    ...ending,
  };
  const commitNotice =
    notice &&
    (await owner.events.prepare(notice, {
      installationId: operation.tool,
      phase: failure?.stage ?? patch.state,
      code: failure?.code,
      output: failure?.output ?? undefined,
      owner: plan.evidence,
      version: operation.version,
      installed: plan.installed,
      intendedDigest: plan.candidate.digest,
      channel: plan.candidate.channel,
      installer: plan.proof.installer,
      platform: process.platform,
      arch: process.arch,
    }));
  const saved = await Effect.runPromise(
    owner.sql.withTransaction(
      Effect.gen(function* () {
        const next = yield* operationStore(owner.sql).update(operation, { ...patch, held: null });
        if (!next) return false;
        if (commitNotice) yield* commitNotice;
        // However it ended, the next automatic run waits for the next interval. An update the user
        // started counts only once their command could have run.
        const untouched = patch.state !== "done" && (!failure || preparing.has(failure.stage));
        if (usesOwnCommand(plan.proof) && !(operation.manual && untouched))
          yield* owner.policy.record(operation.tool, plan.evidence, Date.now());
        if (patch.state === "done") {
          yield* owner.policy.checkedOffer(operation.tool, plan.evidence, null);
          // A verified version settles every earlier failure of this tool.
          yield* owner.sql`UPDATE maintenance_incidents SET state='resolved',detail=NULL
            WHERE installation=${operation.tool}
              AND state NOT IN ('dismissed','cancelled','resolved')`;
        } else if (plan.repairOf && ending)
          yield* repairStore(owner.sql).keepOpen(plan.repairOf, ending.description, null);
        return true;
      }),
    ),
  );
  if (!saved) return "polling";
  await Effect.runPromise(owner.toolUpdates.release(operation.id));
  owner.external.delete(operation.tool);
  owner.toolChanged?.(operation.tool);
  // Cleanup is best effort: the journal keeps private output for at most 30 days by itself.
  await acknowledge(owner.installer, operation.id, {
    output: !keepOutput,
    snapshot: false,
  }).catch(() => undefined);
  if (patch.state === "done") await dropOlderCopies(turn);
  return "delivered";
}

/** The copy kept by an earlier update has done its job once a newer one is verified. */
async function dropOlderCopies({ owner, operation }: Turn) {
  const older = await Effect.runPromise(owner.sql<{ id: string }>`
    SELECT id FROM maintenance_operations
    WHERE tool=${operation.tool} AND id<>${operation.id} AND created<${operation.created}`);
  for (const { id } of older)
    await acknowledge(owner.installer, id, { output: false, snapshot: true }).catch(
      () => undefined,
    );
}

/** How a user's own command ended. It says nothing about a newer version, so bigbud does not. */
function commandEnding({ plan, manual }: Operation, version: string): Ending | null {
  if (version !== unknownVersion && version !== plan.installed)
    return {
      type: "success",
      title: `${plan.name} updated to ${version}`,
      description: "Your command finished and the installed version was checked.",
    };
  // An automatic run that changed nothing visible is not worth a message every few days.
  if (!manual) return null;
  return version === unknownVersion
    ? {
        type: "success",
        title: `${plan.name}: your command finished`,
        description: "It ended without an error. bigbud can’t read a version for this tool.",
      }
    : {
        type: "success",
        title: `${plan.name} is still ${version}`,
        description: "Your command finished without an error and the version did not change.",
      };
}

export const succeed = (turn: Turn, version: string, note?: string) => {
  const { operation } = turn;
  const ending: Ending | null = usesOwnCommand(operation.plan.proof)
    ? commandEnding(operation, version)
    : {
        type: "success",
        title: `${operation.plan.name} updated to ${version}`,
        description: "The installed version was verified.",
      };
  return finish(
    turn,
    { state: "done", version, failure: null, waiting: [] },
    // A service that still runs the old version is always worth telling.
    note
      ? { type: "success", title: `${operation.plan.name} updated`, ...ending, description: note }
      : ending,
    false,
  );
};

/**
 * Whether a failure deserves an incident. An automatic update that never got to installing is
 * tried again by itself, a lost connection or a command nobody saw end needs no repair, and a
 * repair being checked already has an incident.
 */
const noRepair = new Set(["offline", "outcome_unknown"]);
const needsRepair = ({ manual, plan }: Operation, failure: StepFailure) =>
  !plan.repairOf && !noRepair.has(failure.code) && (manual || !preparing.has(failure.stage));

/** A failed, interrupted or unhealthy update. Creates exactly one incident for this operation. */
export const fail = (turn: Turn, failure: StepFailure, detail?: string) =>
  finish(
    turn,
    { state: "failed", failure, waiting: [] },
    {
      type: needsRepair(turn.operation, failure) ? "error" : "warning",
      title: `${turn.operation.plan.name} couldn’t update`,
      description: detail ?? "Open Maintenance to review the prepared fix.",
    },
    true,
  );

export const cancel = (turn: Turn) =>
  finish(
    turn,
    { state: "cancelled", waiting: [] },
    {
      type: "info",
      title: `${turn.operation.plan.name} update cancelled`,
      description: "Nothing was installed.",
    },
    false,
  );

export const expire = (turn: Turn) =>
  finish(
    turn,
    { state: "expired", waiting: [] },
    {
      type: "warning",
      title: `${turn.operation.plan.name} update expired`,
      description: "It waited for a day without being able to start. Nothing was installed.",
    },
    false,
  );

const endWithNotice = (turn: Turn, title: string, description: string) =>
  finish(turn, { state: "cancelled", waiting: [] }, { type: "info", title, description }, false);

/** An update that a person has to look at first. It is not a failure, so nothing needs repair. */
export const needsPerson = (turn: Turn, description: string) => {
  const { manual, plan } = turn.operation;
  const title = manual ? `${plan.name} wasn’t updated` : `${plan.name} update needs your review`;
  return endWithNotice(turn, title, description);
};

export const upToDate = (turn: Turn) =>
  endWithNotice(
    turn,
    `${turn.operation.plan.name} is up to date`,
    "It already has the newest version. Nothing was installed.",
  );

export const failure = (code: string, stage: string): StepFailure => ({
  code,
  stage,
  exit_code: null,
  output: null,
  truncated: false,
});
