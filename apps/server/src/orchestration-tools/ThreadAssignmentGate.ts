import { Context, Effect } from "effect";
import type { ServerAssignmentPolicy } from "./ThreadAssignmentGate.policy.ts";
import type { Grant } from "../workspace-access/WorkspaceTaskAccess.types.ts";
import type {
  AssignmentProof,
  AssignmentRequest,
  AssignmentSlot,
  makeThreadAssignmentSlots,
} from "./ThreadAssignmentSlots.ts";

export interface AssignmentIsolation {
  readonly slot: AssignmentSlot;
  readonly pickup: Effect.Effect<void, Error>;
  readonly operation: (grant: Grant) => Effect.Effect<void, Error>;
}

/** Installed by the backend, never selected by a tool argument. Absent on legacy routes.
 * resolve must bind the exact normalized request to the authenticated turn and resolved target.
 * Only a server-authored, non-executable result may be classified as a report.
 * isolate must install durable pickup/operation checks and cancellation before returning,
 * including on queued delivery, model changes and restart. No native or home fallback.
 */
export interface ThreadAssignmentGateShape {
  readonly slots: Effect.Success<typeof makeThreadAssignmentSlots>;
  readonly resolve: (
    request: AssignmentRequest,
  ) => Effect.Effect<AssignmentProof | "report" | null, Error>;
  readonly isolate?: (binding: AssignmentIsolation) => Effect.Effect<void, Error>;
}

export const ThreadAssignmentGate = Context.Reference<
  ServerAssignmentPolicy | ThreadAssignmentGateShape | "deny" | null
>("bigbud/orchestration-tools/ThreadAssignmentGate", { defaultValue: () => null });

export const threadAssignmentGateFor = Effect.fn("threadAssignmentGateFor")(function* (
  caller: string,
  recipient?: string,
  projectId?: string,
) {
  const gate = yield* ThreadAssignmentGate;
  if (!gate || gate === "deny" || !("restricted" in gate)) return gate;
  return (yield* gate.restricted(caller, recipient, projectId)) ? ("deny" as const) : null;
});

export const admitThreadAssignment = Effect.fn("admitThreadAssignment")(function* (
  request: AssignmentRequest,
) {
  const gate = yield* threadAssignmentGateFor(
    request.callerThreadId,
    request.kind === "send" ? request.threadId : undefined,
    request.kind === "worker" ? undefined : request.projectId,
  );
  if (!gate) return null;
  if (gate === "deny")
    return yield* Effect.fail(new Error("Scoped worker isolation is unavailable."));
  const proof = yield* gate.resolve(request);
  if (proof === "report" && request.kind === "send") return null;
  if (!proof || proof === "report") {
    return yield* Effect.fail(new Error("Assigning work requires an explicit user request."));
  }
  if (!gate.isolate)
    return yield* Effect.fail(new Error("Scoped worker isolation is unavailable."));
  const slot = yield* gate.slots.reserve(request, proof);
  yield* gate.slots.lock(slot);
  const pickup = gate.slots.check(slot.assignmentId, slot.workerId);
  yield* pickup;
  yield* gate.isolate({
    slot,
    pickup,
    operation: (grant) => gate.slots.check(slot.assignmentId, slot.workerId, grant),
  });
  yield* pickup;
  return { slot, pickup, delivered: gate.slots.delivered(slot) };
});
