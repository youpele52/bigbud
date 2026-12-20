import type * as SqlClient from "effect/sql/SqlClient";
import type { AssignmentSlot } from "../orchestration-tools/ThreadAssignmentSlots.ts";
import type { WorkspaceWorkerJob } from "./WorkspaceWorker.runtime.ts";
import type { WorkspaceStart } from "./WorkspaceRequest.ts";
import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import { isRemoteAgentExecutionTarget } from "../remote-agent/remoteAgentTransport.ts";
import type { CodexRemoteHome } from "../codex/codexAppServerManager.isolation.home.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";

// A remote caller is a separately pinned home, never the default execution
// directory of the assignment. A reconnect may change only its incarnation.
export const pinWorkerCaller = Effect.fn("pinWorkerCaller")(function* (
  resolver: typeof WorkspaceDestinationResolver.Service,
  callerProjectId: string,
  home: CodexRemoteHome,
) {
  const { executionTargetId, cwd } = home;
  if (!isRemoteAgentExecutionTarget(executionTargetId)) return null;
  const request = { projectId: ProjectId.make(callerProjectId) };
  const result = yield* resolver.resolve(request);
  if (result.status !== "resolved") return null;
  const { destination } = result;
  const { owner, rootIdentity, leafIdentity, canonicalRoot } = destination;
  const channel = resolver.currentRemote(executionTargetId);
  if (
    !channel ||
    !channel.agentEpoch ||
    channel.transport !== "remote-agent" ||
    !isDeepStrictEqual(channel.owner, owner) ||
    owner.executionTargetId !== executionTargetId ||
    owner.platform !== "linux" ||
    canonicalRoot !== cwd ||
    !rootIdentity ||
    rootIdentity !== leafIdentity ||
    destination.scope !== "subtree" ||
    destination.worktreePath ||
    destination.suffix.length
  )
    return null;
  const verify = Effect.gen(function* () {
    const checked = yield* resolver.revalidate(request, destination);
    const live = resolver.currentRemote(executionTargetId);
    if (
      checked.status !== "resolved" ||
      !isDeepStrictEqual(checked.destination, destination) ||
      !live ||
      live.connection !== channel.connection ||
      live.agentEpoch !== channel.agentEpoch ||
      !isDeepStrictEqual(live.owner, owner)
    )
      return yield* Effect.fail(new Error("Caller workspace changed."));
  });
  return {
    verify,
    binding: JSON.stringify([
      callerProjectId,
      owner.backendId,
      executionTargetId,
      owner.hostIdentity,
      owner.accountIdentity,
      canonicalRoot,
      rootIdentity,
    ]),
  };
});

export const workerCaller = Effect.fn("WorkspaceWorker.caller")(function* (
  sql: SqlClient.SqlClient,
  { start }: WorkspaceStart,
  recovery: WorkerRecovery | undefined,
  current: Effect.Effect<boolean>,
) {
  if (recovery) {
    yield* recovery.current;
    return recovery.callerProjectId;
  }
  const [row] = yield* sql<{
    projectId: string;
  }>`SELECT project_id AS projectId FROM projection_threads
    WHERE thread_id=${start.payload.threadId} AND deleted_at IS NULL AND deleting_at IS NULL AND archived_at IS NULL
      AND json_extract(pending_turn_start_json,'$.messageId')=${start.payload.messageId}
      AND json_extract(pending_turn_start_json,'$.requestedSequence')=${start.sequence}`;
  if (!row || !(yield* current))
    return yield* Effect.fail(new Error("Worker authorization unavailable."));
  return row.projectId;
});

export interface WorkerRecovery {
  privateProvider?: import("./WorkspaceWorker.recovery.private.ts").PrivateParent | undefined;
  remoteHome?: CodexRemoteHome;
  slot: AssignmentSlot;
  ordinal: number;
  taskId: string;
  callerProjectId: string;
  model: string;
  cwd: string;
  current: Effect.Effect<void, Error>;
  launch: Effect.Effect<(job: WorkspaceWorkerJob, signal: AbortSignal) => Promise<string>, Error>;
}
