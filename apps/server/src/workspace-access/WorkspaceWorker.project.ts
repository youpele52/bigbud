import * as Effect from "effect/Effect";
import {
  makeWorkspaceAgentReader,
  type WorkspaceReaderConnection,
} from "./WorkspaceAgentReader.ts";
import { makeWorkspaceFileDispatcher } from "./WorkspaceFileDispatcher.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import type { WorkspacePolicy } from "./WorkspacePolicy.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { TaskRef } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceWorkerJob } from "./WorkspaceWorker.runtime.ts";
import type { AssignmentSlot } from "../orchestration-tools/ThreadAssignmentSlots.ts";
import { unavailable } from "./WorkspaceReplay.ts";
import { sameRenewableGrant } from "./WorkspaceContinuity.ts";

export interface ProjectAssignment {
  selection: WorkspaceDestinationSelection;
  resolver: typeof WorkspaceDestinationResolver.Service;
  policy: WorkspacePolicy;
}

// The project worker shares the direct broker's listing-derived IDs, version
// checks, receipt journal and instruction gates, not the caller's native handle.
export function projectDispatcher(
  project: ProjectAssignment,
  access: typeof WorkspaceTaskAccess.Service,
  parent: TaskRef,
  slot: AssignmentSlot,
  current: () => WorkspaceReaderConnection | undefined,
  check: (signal?: AbortSignal) => Promise<void>,
): NonNullable<WorkspaceWorkerJob["project"]> {
  return async (token) => {
    const { selection, policy, resolver } = project;
    const { destination } = selection;
    if (
      token.threadId !== slot.workerId ||
      token.orchestrationTurnId !== slot.assignmentId ||
      token.grantRevision !== parent.revision ||
      token.backendId !== parent.backendId ||
      !destination.projectId ||
      destination.scope !== "subtree"
    )
      throw new Error("Unbound project assignment");
    await check(token.signal);
    const sessionEpoch = `worker:${slot.workerId}:${token.sessionEpoch}`;
    const task = await Effect.runPromise(
      access.workerTurn(parent, slot.assignmentId, slot.workerId, sessionEpoch),
      { signal: token.signal },
    );
    if (
      !task.handle ||
      !task.grants.length ||
      !task.grants.every((g) =>
        sameRenewableGrant({ ...g, operation: "browse" }, { destination, operation: "browse" }),
      )
    )
      throw new Error("Worker root changed");
    const owner = makeWorkspaceAgentReader(access, (id) =>
      id === destination.owner.executionTargetId ? current() : undefined,
    );
    const { dispatch } = makeWorkspaceFileDispatcher(
      {
        kind: "admitted",
        task,
        turnId: slot.assignmentId,
        sessionEpoch,
        handle: task.handle,
        selected: [selection],
      },
      {
        workerAdmission: token,
        policy,
        resolver,
        access,
        withLease: async (grant, binding, signal, use) => {
          await check(signal);
          return owner(grant, binding, signal, use);
        },
      },
    );
    const canPropose = task.grants.some((g) => g.operation === "worker-propose");
    let remaining = 64;
    return async (admission, call) => {
      if (
        admission !== token ||
        remaining-- <= 0 ||
        !(
          [
            "destination_list",
            "destination_read",
            "destination_search",
            "destination_check",
          ].includes(call.tool) ||
          (canPropose && call.tool === "destination_propose")
        )
      )
        return unavailable();
      return dispatch(admission, call);
    };
  };
}
