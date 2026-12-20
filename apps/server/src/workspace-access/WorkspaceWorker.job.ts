import { projectDispatcher, type ProjectAssignment } from "./WorkspaceWorker.project.ts";
import * as Effect from "effect/Effect";
import type { WorkspaceReaderConnection } from "./WorkspaceAgentReader.ts";
import type { AssignmentSlot } from "../orchestration-tools/ThreadAssignmentSlots.ts";
import type { LocalWorkspaceAgentShape } from "../workspace-runtime/Services/LocalWorkspaceAgent.ts";
import { executeAuthenticatedWorkspaceRead } from "./WorkspaceOwner.agent.ts";
import { notifyWorkspaceAccess } from "./WorkspaceAccessView.events.ts";
import { stageWorkspaceProposal } from "./WorkspaceProposal.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { TaskRef, Grant } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceWorkerJob } from "./WorkspaceWorker.runtime.ts";

// Even proposal work has a read-only transport. The local agent receives no mutation request.
export const makeWorkerJob = Effect.fn("makeWorkerJob")(function* (input: {
  agent: LocalWorkspaceAgentShape | undefined;
  reader: WorkspaceReaderConnection | undefined;
  access: typeof WorkspaceTaskAccess.Service;
  parent: TaskRef;
  slot: AssignmentSlot;
  destination: Grant["destination"];
  target: WorkspaceWorkerJob["target"];
  project?: ProjectAssignment;
  objective: string;
  guidance: string;
  verify: Effect.Effect<void, Error>;
  propose: boolean;
}) {
  const { agent, reader, access, parent, slot, destination, target, verify, propose } = input;
  const { owner, leafIdentity } = destination;
  const remote = owner.executionTargetId !== "local";
  if (remote !== !!reader || (reader && reader.transport !== "remote-agent"))
    return yield* Effect.fail(new Error("Worker transport mismatch."));
  const connection = reader
    ? reader.connection
    : agent
      ? yield* Effect.tryPromise(() => agent.getConnection()).pipe(Effect.timeout("10 seconds"))
      : null;
  const agentEpoch = reader ? reader.agentEpoch : agent?.agentEpoch;
  if (!leafIdentity || !agentEpoch || !connection?.supportsCapability("workspace.scoped-read"))
    return yield* Effect.fail(new Error("Scoped worker transport unavailable."));
  const check = async (signal?: AbortSignal) => {
    await Effect.runPromise(verify, signal ? { signal } : undefined);
    if ((!reader && agent?.agentEpoch !== agentEpoch) || signal?.aborted)
      throw new Error("Stale worker transport.");
  };
  if (input.project && !connection.supportsCapability("workspace.scoped-list"))
    return yield* Effect.fail(new Error("Worker listing unavailable."));
  const binding = {
    backend: reader ? ("remote-agent" as const) : ("local" as const),
    hostId: owner.hostIdentity,
    accountId: owner.accountIdentity,
    generation: owner.bindingRevision,
    rootIdentity: destination.rootIdentity,
    canonicalRoot: destination.canonicalRoot,
    relativePath: destination.suffix.join("/"),
    revision: destination.revision,
    taskRevision: parent.revision,
    leaseId: slot.assignmentId,
  };
  const read = async (signal: AbortSignal) => {
    const result = await executeAuthenticatedWorkspaceRead(
      binding,
      { kind: "read", maxBytes: 65536 },
      async (_, deadline) => {
        await check(deadline);
        return { binding, connection, agentEpoch, leafIdentity };
      },
      signal,
    );
    if (result.kind !== "read") throw new Error("Worker file unavailable.");
    return result;
  };
  let version: string | undefined;
  const proposal = async (expected: string, replacement: string, signal: AbortSignal) => {
    if (!version || expected !== version)
      throw new Error("A worker proposal requires the original read version.");
    const latest = await read(signal);
    await check(signal);
    if (
      latest.version !== expected ||
      stageWorkspaceProposal(
        access,
        parent,
        { destination, operation: "propose" },
        expected,
        latest.bytes,
        replacement,
      ) !== true
    )
      throw new Error("Worker proposal refused.");
    notifyWorkspaceAccess(access, parent);
  };
  return {
    ...(input.project
      ? {
          project: projectDispatcher(
            input.project,
            access,
            parent,
            slot,
            () =>
              reader ??
              (agent?.agentEpoch === agentEpoch
                ? { connection, agentEpoch, transport: "local", owner }
                : undefined),
            check,
          ),
        }
      : {}),
    workerId: slot.workerId,
    assignmentId: slot.assignmentId,
    backendId: parent.backendId,
    revision: parent.revision,
    destinationId: destination.id,
    target,
    objective: input.objective,
    guidance: input.guidance,
    check,
    read: async (signal: AbortSignal) => {
      const result = await read(signal);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(result.bytes);
      version = result.version;
      return { text, version: result.version };
    },
    ...(propose ? { propose: proposal } : {}),
  } satisfies WorkspaceWorkerJob;
});
