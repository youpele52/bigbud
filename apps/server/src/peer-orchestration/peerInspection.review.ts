import { profiles, protocolFocus, allowsFinding } from "./peerInspection.profile.ts";
import type { ServerSettingsService } from "../ws/serverSettings.ts";
import { randomUUID } from "node:crypto";
import { Effect, Schema } from "effect";
import { PeerReviewFinding } from "@bigbud/contracts/server/remotePeer.inspection.ts";
import type { MemoryStore } from "../learning/Services/MemoryStore.ts";
import { readWorkspacePolicy } from "../workspace-access/WorkspacePolicy.ts";
import {
  executeAuthenticatedWorkspaceRead,
  type VerifiedReadOwner,
} from "../workspace-access/WorkspaceOwner.agent.ts";
import { recoveredWorkerRuntime } from "../workspace-access/WorkspaceWorker.runtime.ts";
import type { InspectionAuthority } from "./peerInspectionWorker.authority.ts";

export interface ReviewConfig {
  readonly binary: string;
  readonly endpoint: string;
  readonly settings: Pick<typeof ServerSettingsService.Service, "getSettings">;
  readonly memory: Pick<typeof MemoryStore.Service, "read">;
}

// Model output never becomes a peer payload, not even a truncated excerpt.
// A single allowlisted classification selects coordinator-owned wording.
const reports: Record<PeerReviewFinding, string> = {
  "boundary-condition":
    "A boundary case may produce the wrong result. Check empty inputs and the first and last valid index.",
  "stale-state":
    "A result may use stale state. Check whether an older asynchronous completion can replace a newer value.",
  "missing-validation":
    "A value appears to be used before its shape or range is checked. Validate it at the input boundary.",
  "missing-assertion":
    "A test appears to exercise code without asserting the outcome. Add an assertion on the observable result.",
  "untested-failure":
    "The visible tests appear to omit a failure path. Add a case that checks the error and resulting state.",
  "untested-boundary":
    "The visible tests appear to omit boundary inputs. Add empty and limit cases with explicit expectations.",
  "empty-catch":
    "An exception appears to be swallowed by an empty catch block. Handle the failure explicitly or propagate it to the caller.",
  "unhandled-rejection":
    "A promise rejection appears to be unhandled. Await the operation inside an error boundary or attach a rejection handler.",
  "unchecked-response":
    "An HTTP response appears to be consumed without checking its status. Check success before parsing or using the body.",
  "unhandled-parse":
    "Parsing appears to assume valid input. Handle malformed input before using the parsed result.",
  "no-obvious-issue":
    "The worker found no obvious issue for this focus in this file. This is a static review, not a passing test.",
  "needs-context":
    "The worker could not complete this assessment from this file alone. Ask for the specific missing context; do not broaden access automatically.",
};
export const describePeerFinding = (finding: PeerReviewFinding) => reports[finding];
export async function reviewPeerFile(
  config: ReviewConfig,
  authority: InspectionAuthority,
  proof: Effect.Success<InspectionAuthority["inspect"]>,
  authorize: (signal: AbortSignal) => Promise<VerifiedReadOwner>,
  signal: AbortSignal,
) {
  const focus = protocolFocus(authority.input.protocol);
  if (!focus) throw new Error("Review profile unavailable");
  const { label, codes } = profiles[focus];
  const objective = `Review the single assigned JavaScript or TypeScript file for ${label}. Do not execute it. Return exactly one of these codes for the most important likely defect: ${codes.join(", ")}, no-obvious-issue, needs-context. Use needs-context if uncertain. No quotes, excerpts, explanations or other text.`;
  const { destination, model } = proof;
  const { projectId, owner } = destination;
  if (!projectId || !model || signal.aborted) throw new Error("Review unavailable");
  const policy = await Effect.runPromise(
    readWorkspacePolicy([{ destination, request: { projectId } }], config.memory),
    { signal },
  );
  if (policy.required.size) throw new Error("Review policy unavailable");
  const check = async () => {
    signal.throwIfAborted();
    await authorize(signal);
    signal.throwIfAborted();
  };
  await check();
  const run = recoveredWorkerRuntime(config.binary, config.endpoint);
  const code = await run(
    {
      target: { cwd: authority.input.workspaceRoot, model },
      workerId: `peer-review:${randomUUID()}`,
      assignmentId: authority.input.dispatchId,
      backendId: owner.backendId,
      revision: destination.revision,
      destinationId: destination.id,
      objective,
      guidance: policy.notice,
      check,
      read: async (current) => {
        const deadline = AbortSignal.any([signal, current]);
        const { binding } = await authorize(deadline);
        const result = await executeAuthenticatedWorkspaceRead(
          binding,
          { kind: "read", maxBytes: 65536 },
          (_, abort) => authorize(abort),
          deadline,
        );
        if (result.kind !== "read" || result.bytes.includes(0))
          throw new Error("Review input unavailable");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(result.bytes);
        return { text, version: result.version };
      },
    },
    signal,
  );
  await check();
  if (!Schema.is(PeerReviewFinding)(code) || !allowsFinding(authority.input.protocol, code))
    throw new Error("Invalid review classification");
  return code;
}
