import * as Effect from "effect/Effect";
import type { DeliveryOutcome } from "../../delivery/dispatcher.ts";
import type { Owner } from "../owner.ts";
import { begin, status, usesOwnCommand, type StepKind, type StepStatus } from "../worker.ts";
import type { Operation, OperationPatch } from "./Operation.store.ts";

/** Everything one state needs: the row, and how to move it on. */
export interface Turn {
  readonly owner: Owner;
  readonly operation: Operation;
  /** Applies a patch only if nothing else changed the row meanwhile. */
  readonly move: (patch: OperationPatch) => Promise<DeliveryOutcome>;
}

/** Steps that change this computer. They are started once and never repeated automatically. */
const changesComputer = new Set<StepKind>(["refresh", "install", "restore", "restart_service"]);

/**
 * Returns the journal's answer for one step, starting it first when it was never started. The
 * installer outlives this process, so only the journal can say whether it ran.
 */
export async function step(turn: Turn, kind: StepKind): Promise<StepStatus | "blocked"> {
  const { owner, operation } = turn;
  const { proof, candidate } = operation.plan;
  const current = await status(owner.installer, operation.id);
  if (current.step === kind && current.attempt === operation.attempt && current.state !== "absent")
    return current;
  if (current.state === "running") return current;
  if (changesComputer.has(kind) && owner.writesStopped?.()) return "blocked";
  const started = await begin(owner.installer, {
    operation_id: operation.id,
    attempt: operation.attempt,
    step: {
      kind,
      installation: proof,
      candidate,
      approved_digest: operation.approvedDigest,
      grant:
        kind === "install"
          ? {
              authorized: true,
              installation_id: proof.installation_id,
              candidate_digest: candidate.digest,
              grant_generation: 1,
            }
          : null,
    },
  });
  await Effect.runPromise(
    owner.sql`UPDATE maintenance_operations SET step_started=${Date.now()}
      WHERE id=${operation.id} AND state=${operation.state}`,
  );
  return started;
}

/** Ends the hold without ending the update, so chats keep working meanwhile. */
export async function releaseHold(turn: Turn, patch: OperationPatch) {
  const outcome = await turn.move({ waiting: [], ...patch, held: null });
  await Effect.runPromise(turn.owner.toolUpdates.release(turn.operation.id));
  return outcome;
}

/** Something outside bigbud's chats is in the way. Looks again later instead of holding them. */
export async function waitWithoutHold(
  turn: Turn,
  reasons: ReadonlyArray<string>,
): Promise<DeliveryOutcome> {
  const { state, held, waiting } = turn.operation;
  if (state !== "waiting_for_tool" || held || JSON.stringify(waiting) !== JSON.stringify(reasons))
    await releaseHold(turn, { state: "waiting_for_tool", waiting: reasons });
  return "deferred";
}

/** bigbud's own routes through the installers a typed command may start with. */
const knownInstallers: Partial<Record<string, string>> = {
  brew: "homebrew",
  npm: "global_npm",
  pnpm: "global_pnpm",
  bun: "global_bun",
  yarn: "global_yarn",
};

/** The file name of the program a typed command starts, as the worker finds it. */
const firstProgram = (command: string) =>
  command
    .split(/\s+/)
    .map((word) => word.replace(/^["']+|["']+$/g, ""))
    .find((word) => word !== "" && !word.includes("=") && word !== "env")
    ?.split("/")
    .pop();

/** Updates that share one of these change the same files. Vendor updaters share nothing. */
const installerKey = ({ plan: { proof } }: Operation) => {
  if (proof.installer === "native") return `native:${proof.manager_path}`;
  if (!usesOwnCommand(proof)) return proof.installer.replace(/_(formula|cask)$/, "");
  const known = knownInstallers[firstProgram(proof.user_command ?? "") ?? ""];
  return known ?? `${proof.installer}:${proof.manager_path}`;
};

/** Another update is changing the same installer's files, or was asked for first. */
export function installerBusy(operation: Operation, active: ReadonlyArray<Operation>): boolean {
  const working = new Set(["refreshing", "previewing", "rechecking"]);
  const changing = new Set(["snapshotting", "installing", "verifying", "restarting_service"]);
  return active.some((other) => {
    if (other.id === operation.id) return false;
    if (installerKey(other) !== installerKey(operation)) return false;
    if (changing.has(other.state)) return true;
    return (
      working.has(other.state) &&
      (other.created < operation.created ||
        (other.created === operation.created && other.id < operation.id))
    );
  });
}
