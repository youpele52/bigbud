import * as Schema from "effect/Schema";
import type { DeliveryOutcome } from "../../delivery/dispatcher.ts";
import { currentOffer, identifyTool } from "../external.ts";
import { ReleaseSourceUnavailable } from "../releaseMetadata.ts";
import { usesOwnCommand, VerifyResult, type InstallationProof } from "../worker.ts";
import { fail, failure, succeed } from "./Operation.outcome.ts";
import type { Operation } from "./Operation.store.ts";
import { step, waitWithoutHold, type Turn } from "./Operation.steps.ts";

export async function snapshotting(turn: Turn): Promise<DeliveryOutcome> {
  if (turn.owner.writesStopped?.()) {
    turn.owner.toolUpdates.lock(turn.operation.id, false);
    return turn.move({ state: "waiting_for_tool" });
  }
  const result = await step(turn, "snapshot");
  if (result === "blocked") return "deferred";
  if (result.state === "running") return "polling";
  if (result.state === "succeeded") return turn.move({ state: "installing" });
  if (result.state === "unknown") return turn.move({ attempt: turn.operation.attempt + 1 });
  return fail(
    turn,
    result.failure ?? failure("snapshot_failed", "snapshot"),
    "bigbud could not keep a copy of the old version, so nothing was installed.",
  );
}

/** Never signals the installer and never runs it twice; whatever it did is judged by verifying. */
export async function installing(turn: Turn): Promise<DeliveryOutcome> {
  const result = await step(turn, "install");
  if (result === "blocked") {
    turn.owner.toolUpdates.lock(turn.operation.id, false);
    return turn.move({ state: "waiting_for_tool" });
  }
  if (result.state === "running") return "polling";
  if (result.failure?.stage === "preflight") {
    // The installer never started, so there is nothing to verify.
    if (!["installer_busy", "interrupted"].includes(result.failure.code))
      return fail(turn, result.failure, "A last check failed. Nothing was installed.");
    if (result.failure.code === "installer_busy")
      return waitWithoutHold(turn, ["another installer to finish"]);
    turn.owner.toolUpdates.lock(turn.operation.id, false);
    return turn.move({ state: "waiting_for_tool" });
  }
  return turn.move({
    state: "verifying",
    failure:
      result.state === "succeeded"
        ? null
        : (result.failure ?? failure("installer_interrupted", "install")),
  });
}

/** How long a release source may stay silent about an unexpected newer version. */
const CONFIRM_LIMIT_MS = 10 * 60_000;

/** The vendor installed something newer than approved. Only its own release source can confirm it. */
async function confirmedNewer({ owner, operation }: Turn, installed: InstallationProof) {
  const identified = await identifyTool(owner, operation.tool, operation.plan.path);
  if (identified.proof?.evidence_digest !== installed.evidence_digest) return false;
  const offered = await currentOffer(owner, identified).catch((error) => {
    if (error instanceof ReleaseSourceUnavailable) return null;
    throw error;
  });
  return offered?.status === "current";
}

/** The program is the same file as before, not just the same version. */
const commandChangedNothing = ({ plan }: Operation, proof: InstallationProof) =>
  usesOwnCommand(proof) &&
  proof.canonical_target !== "" &&
  proof.evidence_digest === plan.proof.evidence_digest;

export async function verifying(turn: Turn): Promise<DeliveryOutcome> {
  const { operation } = turn;
  if (operation.restore) return restoring(turn);
  const result = await step(turn, "verify");
  if (result === "blocked") return "deferred";
  if (result.state === "running") return "polling";
  if (result.state === "unknown") return turn.move({ attempt: operation.attempt + 1 });
  if (result.state === "succeeded") {
    // The files decide: a healthy new version is installed even if its installer then complained.
    const verified = Schema.decodeUnknownSync(VerifyResult)(result.result);
    const { version, proof } = verified;
    if (verified.newer_than_approved && !(await confirmedNewer(turn, proof))) {
      if (Date.now() - operation.updated < CONFIRM_LIMIT_MS) return "deferred";
      return fail(
        turn,
        failure("version_changed", "verify"),
        `The installer put in ${version}, which bigbud could not confirm as the current release.`,
      );
    }
    // A command that changed nothing leaves a running service as it is.
    if (commandChangedNothing(operation, proof)) return succeed(turn, version);
    const next = { version, failure: null, plan: { ...operation.plan, proof } };
    if (operation.services.length > 0) return turn.move({ ...next, state: "restarting_service" });
    return succeed(turn, version);
  }
  const broken = result.failure ?? failure("verification_failed", "verify");
  // After a crash the worker finds the lost output while it verifies.
  const recovered = operation.failure?.code === "installer_interrupted" && broken.output !== null;
  const cause = recovered ? { ...broken, stage: "install" } : (operation.failure ?? broken);
  // Only a copy bigbud made of a single file, and only when the new one no longer starts.
  if (broken.code === "version_unhealthy" && operation.keepsOld)
    return turn.move({ restore: true, failure: cause });
  // An interrupted restore is judged by the program that is there now.
  if (cause.code === "version_unhealthy" && broken.code === "version_unchanged")
    return fail(turn, cause, putBack);
  // bigbud stopped while the user's own command ran, and nothing shows that it worked or failed.
  if (broken.code === "outcome_unknown")
    return fail(
      turn,
      broken,
      "bigbud stopped before your command finished, so it can’t tell whether it worked. Use Update now to run it again.",
    );
  const connectionLost =
    !operation.plan.repairOf &&
    broken.code === "version_unchanged" &&
    turn.owner.desktop.facts()?.online !== true;
  if (connectionLost)
    return fail(
      turn,
      failure("offline", "install"),
      "The connection was lost. The old version still works. Try again when you are online.",
    );
  return fail(turn, cause);
}

const putBack = "The new version did not start, so bigbud put the old one back.";

async function restoring(turn: Turn): Promise<DeliveryOutcome> {
  const cause = turn.operation.failure ?? failure("version_unhealthy", "verify");
  const result = await step(turn, "restore");
  if (result === "blocked") return fail(turn, cause);
  if (result.state === "running") return "polling";
  // It starts after all, only slowly, or nobody saw how the restore ended. Judge it once more,
  // without another restore.
  if (result.state === "unknown" || result.failure?.code === "still_works")
    return turn.move({ restore: false, keepsOld: false, attempt: turn.operation.attempt + 1 });
  return result.state === "succeeded"
    ? fail(turn, cause, putBack)
    : fail(turn, cause, "The new version does not start. Open Maintenance to review the fix.");
}
