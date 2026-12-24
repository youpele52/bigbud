import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import type { DeliveryOutcome } from "../../delivery/dispatcher.ts";
import { allowed } from "../operations.ts";
import { reasonText, updatableTools, usesHomebrew } from "../tools.ts";
import { PreviewResult, status, usesOwnCommand } from "../worker.ts";
import { fail, failure, needsPerson } from "./Operation.outcome.ts";
import { lookAgain, renewOffer } from "./Operation.offer.ts";
import { DAY_MS, operationStore, type OperationPatch } from "./Operation.store.ts";
import { installerBusy, releaseHold, step, waitWithoutHold, type Turn } from "./Operation.steps.ts";
import { stopIdleSessions, toolUse } from "./Operation.usage.ts";

const run = Effect.runPromise;
const offline = (turn: Turn) => turn.owner.desktop.facts()?.online !== true;
const busyInstaller = async (turn: Turn) =>
  installerBusy(turn.operation, await run(operationStore(turn.owner.sql).active));

export async function refreshing(turn: Turn): Promise<DeliveryOutcome> {
  if (offline(turn)) return "deferred";
  if (!usesHomebrew(turn.operation.plan.proof)) return renewOffer(turn);
  if (await busyInstaller(turn)) return "deferred";
  const result = await step(turn, "refresh");
  if (result === "blocked") return "deferred";
  if (result.state === "running") return "polling";
  // A lost refresh changed no tool, and the preview below reads whatever list is there.
  if (result.state === "failed" && result.failure) {
    if (offline(turn)) return "deferred";
    if (result.failure.code === "installer_busy") {
      await turn.move({ attempt: turn.operation.attempt + 1 });
      return "deferred";
    }
    return fail(
      turn,
      result.failure,
      "Homebrew could not refresh its list. Nothing was installed.",
    );
  }
  return renewOffer(turn);
}

/** Preview answers that mean "not now" and leave nothing to repair. */
const refusals = new Map([
  ["pinned", reasonText("pinned")],
  ["updates_disabled", reasonText("updates_disabled")],
  ["version_changed", "The offered version changed. Check for updates again."],
  ["identity_changed", "This copy changed since the last check. Check for updates again."],
]);

/** Runs the read-only preview and returns its change list, or how the update ended without one. */
async function preview(turn: Turn): Promise<typeof PreviewResult.Type | DeliveryOutcome> {
  if (await busyInstaller(turn))
    return turn.operation.state === "rechecking"
      ? waitWithoutHold(turn, ["another update to finish"])
      : "polling";
  const result = await step(turn, "preview");
  if (result === "blocked") return "deferred";
  if (result.state === "running") return "polling";
  if (result.state === "succeeded") return Schema.decodeUnknownSync(PreviewResult)(result.result);
  // Previews change nothing, so an interrupted one simply runs again.
  if (result.state === "unknown") return turn.move({ attempt: turn.operation.attempt + 1 });
  if (offline(turn)) return "deferred";
  const refused = refusals.get(result.failure?.code ?? "");
  if (refused && turn.operation.manual) return needsPerson(turn, refused);
  return fail(turn, result.failure ?? failure("preview_failed", "preview"));
}

const previewPatch = (plan: typeof PreviewResult.Type): OperationPatch => ({
  changes: plan.changes,
  services: plan.services,
  servicesShared: plan.services_shared,
  keepsOld: plan.keeps_old_copy,
  digest: plan.digest,
});

export async function previewing(turn: Turn): Promise<DeliveryOutcome> {
  const { owner, operation } = turn;
  const plan = await preview(turn);
  if (typeof plan === "string") return plan;
  const [only] = plan.changes;
  const asOffered =
    plan.changes.length === 1 && only?.kind === "requested" && only.to === operation.version;
  const approved = {
    ...previewPatch(plan),
    state: "waiting_for_tool",
    approvedDigest: plan.digest,
    expires: Date.now() + DAY_MS,
  } as const;
  if (!operation.manual) {
    if (!asOffered)
      return needsPerson(turn, "It would also change other packages. Open Maintenance to review.");
    // Saving a command approved the restart too; the form says so.
    if (
      plan.services_shared &&
      operation.tool === "opencodeV2" &&
      !usesOwnCommand(operation.plan.proof)
    )
      return needsPerson(turn, "It restarts a service other apps may be using. Review it first.");
    return turn.move(approved);
  }
  const use = await toolUse(owner, { ...operation });
  if (asOffered && plan.services.length === 0 && use.confirmed && !operation.plan.mustReview)
    return turn.move(approved);
  return turn.move({
    ...previewPatch(plan),
    state: "needs_approval",
    approvedDigest: null,
    approvalExpires: Date.now() + DAY_MS,
    waiting: use.waiting,
    plan: { ...operation.plan, ...(use.confirmed ? {} : { unconfirmedUse: true }) },
  });
}

/** Holds new turns, then waits until nothing uses the tool. */
export async function waitingForTool(turn: Turn): Promise<DeliveryOutcome> {
  const { owner, operation } = turn;
  if (owner.writesStopped?.()) return operation.held ? releaseHold(turn, {}) : "deferred";
  if (offline(turn)) return waitWithoutHold(turn, ["an internet connection"]);
  if (await busyInstaller(turn)) return waitWithoutHold(turn, ["another update to finish"]);
  if (!operation.manual) {
    const row = owner.external.get(operation.tool);
    // Automatic updates still belong to the maintenance window and the user's current settings.
    if (!row || !(await allowed(owner, row, await run(owner.policy.read))))
      return operation.held ? releaseHold(turn, {}) : "deferred";
  }
  const use = await toolUse(owner, operation);
  const unconfirmed = !use.confirmed && !operation.plan.unconfirmedUse;
  const waiting = unconfirmed
    ? [...use.waiting, `bigbud can’t confirm that ${operation.plan.name} is idle`]
    : use.waiting;
  // These can last for hours, and holding bigbud's own chats would not end them any sooner.
  if (use.outside || (unconfirmed && !operation.manual)) {
    await waitWithoutHold(turn, waiting);
    return use.outside ? "polling" : "deferred";
  }
  if (!operation.held) {
    const providers = [...(updatableTools.get(operation.tool)?.providers ?? [])];
    // Held in memory first: a turn accepted before the row commits is still seen as busy below.
    owner.toolUpdates.hold(operation.id, providers);
    return turn.move({ held: providers, waiting: [] });
  }
  if (waiting.length === 0)
    return turn.move({ state: "rechecking", attempt: operation.attempt + 1, waiting: [] });
  const unchanged = JSON.stringify(waiting) === JSON.stringify(operation.waiting);
  // Only the doubt is left, twice in a row. The user has to say whether the tool is really idle.
  if (unconfirmed && operation.manual && use.waiting.length === 0 && unchanged)
    return releaseHold(turn, {
      state: "needs_approval",
      approvedDigest: null,
      approvalExpires: Date.now() + DAY_MS,
      plan: { ...operation.plan, unconfirmedUse: true },
    });
  if (!unchanged) await turn.move({ waiting });
  return "polling";
}

/** Confirms that what was approved is still exactly what would happen, then closes idle sessions. */
export async function rechecking(turn: Turn): Promise<DeliveryOutcome> {
  const { owner, operation } = turn;
  const { plan } = operation;
  const wait = (waiting: ReadonlyArray<string>) => {
    owner.toolUpdates.lock(operation.id, false);
    return turn.move({ state: "waiting_for_tool", waiting });
  };
  if (owner.writesStopped?.()) return wait([]);
  if ((await status(owner.installer, operation.id)).state === "running") return "polling";
  const look = await lookAgain(turn);
  if (!look) return waitWithoutHold(turn, ["the release source to respond"]);
  if ("changed" in look) return fail(turn, failure(look.changed, "recheck"));
  const { proof, offered } = look;
  if (
    proof.evidence_digest !== plan.proof.evidence_digest ||
    offered.candidate?.digest !== plan.candidate.digest
  ) {
    if (offered.status !== "available" || !offered.candidate)
      return needsPerson(
        turn,
        "The offered version is no longer available. Nothing was installed.",
      );
    if (!operation.manual)
      return needsPerson(turn, "The offered version changed. bigbud will check it again.");
    return releaseHold(turn, {
      state: "previewing",
      attempt: operation.attempt + 1,
      version: offered.candidate.version,
      approvedDigest: null,
      plan: { ...plan, proof, candidate: offered.candidate, mustReview: true },
    });
  }

  const result = await preview(turn);
  if (typeof result === "string") return result;
  if (result.digest !== operation.approvedDigest) {
    if (!operation.manual)
      return needsPerson(turn, "The list of changes is different now. Open Maintenance to review.");
    return releaseHold(turn, {
      ...previewPatch(result),
      state: "needs_approval",
      approvedDigest: null,
      approvalExpires: Date.now() + DAY_MS,
    });
  }
  // From here nothing may start on these providers, so the last look cannot be raced.
  owner.toolUpdates.lock(operation.id, true);
  const use = await toolUse(owner, operation);
  if (use.waiting.length > 0 || (!use.confirmed && !plan.unconfirmedUse)) return wait(use.waiting);
  if (use.stoppable.length > 0) {
    await stopIdleSessions(owner, operation, use.stoppable);
    // Their processes need a moment to exit; the next run looks again.
    return "polling";
  }
  return turn.move({ state: "snapshotting" });
}
