import type { DeliveryOutcome } from "../../delivery/dispatcher.ts";
import {
  currentOffer,
  identifyTool,
  installationFingerprint,
  launcherUnchanged,
} from "../external.ts";
import { ReleaseSourceUnavailable } from "../releaseMetadata.ts";
import { reasonText } from "../tools.ts";
import { WorkerRefusal, type InstallationProof, type Offered } from "../worker.ts";
import { needsPerson, upToDate } from "./Operation.outcome.ts";
import type { Turn } from "./Operation.steps.ts";

type Look =
  /** Another installer, another launcher or no recognizable copy at all. */
  | { readonly changed: string }
  | { readonly proof: InstallationProof; readonly offered: Offered }
  /** The release source did not answer. */
  | null;

/** Identifies the tool and asks its release source again, instead of trusting an older answer. */
export async function lookAgain({ owner, operation: { tool, plan } }: Turn): Promise<Look> {
  if (!launcherUnchanged(tool, plan.path)) return { changed: "launcher_changed" };
  const identified = await identifyTool(owner, tool, plan.path).catch((error) => {
    if (error instanceof WorkerRefusal) return null;
    throw error;
  });
  const proof = identified?.proof;
  if (!proof || installationFingerprint(tool, plan.path, proof) !== plan.evidence)
    return { changed: identified?.reason_code ?? "installation_changed" };
  const offered = await currentOffer(owner, identified).catch((error) => {
    if (error instanceof ReleaseSourceUnavailable || error instanceof WorkerRefusal) return null;
    throw error;
  });
  return offered && { proof, offered };
}

/** An offer can be days old by the time someone chooses to update, so it is renewed first. */
export async function renewOffer(turn: Turn): Promise<DeliveryOutcome> {
  const { plan, manual } = turn.operation;
  const look = await lookAgain(turn);
  if (!look) return "deferred";
  if ("changed" in look)
    return needsPerson(turn, "This copy changed since the last check. bigbud will check it again.");
  const {
    proof,
    offered: { status, candidate, reason_code },
  } = look;
  if (status === "current") return upToDate(turn);
  if (status !== "available" || !candidate)
    return needsPerson(turn, reasonText(status === "unsupported" ? reason_code : status));
  const newOffer = candidate.digest !== plan.candidate.digest;
  if (newOffer && !manual)
    return needsPerson(turn, "The offered version changed. bigbud will check it again.");
  return turn.move({
    state: "previewing",
    version: candidate.version,
    plan: {
      ...plan,
      proof,
      candidate,
      installed: proof.observed_version,
      ...(newOffer ? { mustReview: true } : {}),
    },
  });
}
