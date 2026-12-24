import { expect, it } from "@effect/vitest";
import { Schema, Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import delegations from "../persistence/Migrations/048_ThreadDelegations.ts";
import tasks from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import assignments from "../persistence/Migrations/201_ThreadAssignmentSlots.ts";
import { makeThreadDelegationRepository } from "../persistence/Layers/ThreadDelegations.ts";
import { makeWorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import { interpretWorkspaceRequest } from "../workspace-access/WorkspaceTaskIntent.ts";
import { ThreadAssignmentGate, type AssignmentIsolation } from "./ThreadAssignmentGate.ts";
import { makeThreadAssignmentSlots } from "./ThreadAssignmentSlots.ts";
import { createThreadViaOrchestration } from "./ThreadOrchestrationTools.createThread.ts";
import {
  callerProjectId,
  callerThreadId,
  makeSystem,
  sourceMessageId,
  targetProjectId,
} from "./ThreadOrchestrationTools.createThread.test.helpers.ts";
import { renderOrchestrationMcpServerSource } from "./orchestrationMcpBridge.template.ts";
import { renderPiOrchestrationBridgeSource } from "./PiOrchestrationBridge.template.ts";
import {
  CROSS_PROJECT_TARGET_TOOL_NOTE,
  CROSS_PROJECT_THREAD_WRITE_GUIDANCE,
  EXPLICIT_ASSIGNMENT_GUIDANCE,
} from "./threadCoordinationGuidance.shared.ts";
import { DELEGATE_TO_HOST_TOOL_DESCRIPTION } from "./peerTools.shared.ts";

const destination = Schema.decodeUnknownSync(WorkspaceDestination)({
  id: "B",
  revision: 1,
  projectId: targetProjectId,
  owner: {
    backendId: "backend",
    executionTargetId: "local",
    hostIdentity: "host",
    accountIdentity: "account",
    platform: "linux",
    bindingRevision: 1,
  },
  canonicalRoot: "/workspace",
  rootIdentity: "inode",
  scope: "file",
  suffix: ["file"],
  leafIdentity: "leaf",
});
const inspect = { destination, operation: "inspect" };
const edit = { destination, operation: "edit" };
const request = {
  kind: "create" as const,
  callerThreadId,
  callerProjectId,
  projectId: targetProjectId,
  sourceMessageId,
  invocationId: "first",
  task: "private assignment",
  title: "Child",
  watchForCompletion: true,
  modelSelection: undefined,
};
const memory = NodeSqliteClient.layerMemory();
const fixture = Effect.fn("assignment.fixture")(function* (text: string, target = destination) {
  const narrowed = { ...inspect, destination: target };
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys=ON`;
  yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
  yield* sql`INSERT INTO projection_threads VALUES (${callerThreadId},NULL)`;
  yield* tasks;
  yield* assignments;
  yield* delegations;
  const origin = {
    threadId: callerThreadId,
    sourceSequence: 1,
    turnSequence: 2,
    commandId: "cmd",
    messageId: "msg",
    text,
  };
  const intent = interpretWorkspaceRequest(origin);
  if (intent.kind !== "new") throw new Error("Invalid test origin");
  const access = makeWorkspaceTaskAccess(sql);
  const parent = yield* access.admit({
    kind: "new",
    threadId: callerThreadId,
    backendId: "backend",
    sessionEpoch: "epoch",
    turnId: "turn",
    origin,
    grants: [narrowed, edit],
  });
  const proof = { parent, origin, clause: intent.clauses[0]!, ordinal: 0, grants: [narrowed] };
  const slots = yield* makeThreadAssignmentSlots;
  const repository = yield* makeThreadDelegationRepository;
  const system = makeSystem();
  const gate = { slots, resolve: () => Effect.succeed(proof), isolate: () => Effect.void };
  const create = (invocationId: string, projectId = targetProjectId) =>
    createThreadViaOrchestration({
      ...request,
      invocationId,
      projectId,
      orchestrationEngine: system.engine,
      threadDelegationRepository: repository,
      projectionThreadWatchRepository: system.projectionThreadWatchRepository,
    });
  return { proof, slots, sql, system, gate, create, revoke: access.revoke(parent) };
});

it.effect(
  "direct requests and unisolated workers never dispatch, even in the current project",
  () =>
    Effect.gen(function* () {
      const { create, gate, system, slots } = yield* fixture("fix B");
      for (const project of [callerProjectId, targetProjectId]) {
        yield* Effect.flip(
          create("first", project).pipe(Effect.provideService(ThreadAssignmentGate, gate)),
        );
      }
      yield* Effect.flip(
        create("first").pipe(
          Effect.provideService(ThreadAssignmentGate, { slots, resolve: gate.resolve }),
        ),
      );
      expect(system.dispatch).not.toHaveBeenCalled();
      expect(yield* slots.pending("backend")).toEqual([]);
    }).pipe(Effect.provide(memory)),
);

it.effect(
  "concurrent retries share one slot, changed payloads fail and a second ordinal needs a second explicit worker",
  () =>
    Effect.gen(function* () {
      const { slots, proof, sql } = yield* fixture("start two threads to review B");
      const second = { ...request, invocationId: "second" };
      const [a, b] = yield* Effect.all(
        [slots.reserve(request, proof), slots.reserve(second, proof)],
        { concurrency: 2 },
      );
      expect(a).toEqual(b);
      expect(yield* slots.pending("backend")).toHaveLength(1);
      for (const change of [
        { task: "different" },
        { projectId: callerProjectId },
        { watchForCompletion: false },
      ]) {
        yield* Effect.flip(slots.reserve({ ...second, ...change }, proof));
      }
      yield* Effect.flip(slots.reserve(second, { ...proof, ordinal: 1 }));
      yield* Effect.flip(slots.reserve(second, { ...proof, grants: [edit] }));
      const other = yield* slots.reserve(
        { ...request, invocationId: "third" },
        { ...proof, ordinal: 1 },
      );
      expect(other.workerId).not.toEqual(a.workerId);
      yield* Effect.flip(
        slots.reserve({ ...request, invocationId: "fourth" }, { ...proof, ordinal: 2 }),
      );
      expect(yield* slots.pending("backend")).toHaveLength(2);
      expect(JSON.stringify(yield* sql`SELECT * FROM thread_assignment_slots`)).not.toContain(
        request.task,
      );
    }).pipe(Effect.provide(memory)),
);

it.effect(
  "a crash after reservation recovers one worker in B without confirmation, preserves watch and fences revoked replay",
  () =>
    Effect.gen(function* () {
      const { slots, proof, system, gate, create, revoke } = yield* fixture(
        "create a thread in B to fix it",
      );
      const reserved = yield* slots.reserve(request, proof);
      const restarted = yield* makeThreadAssignmentSlots;
      expect(yield* restarted.pending("backend")).toMatchObject([{ workerId: reserved.workerId }]);
      const run = (id: string) =>
        create(id).pipe(Effect.provideService(ThreadAssignmentGate, { ...gate, slots: restarted }));
      const results = yield* Effect.all([run("second"), run("third")], { concurrency: 2 });
      expect(results).toContainEqual(
        expect.objectContaining({
          accepted: true,
          childThreadId: reserved.workerId,
        }),
      );
      expect(results).toContainEqual(
        expect.objectContaining({
          accepted: true,
          replayed: true,
          childThreadId: reserved.workerId,
        }),
      );
      expect(system.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "thread.create", projectId: targetProjectId }),
      );
      expect(
        system.dispatch.mock.calls.filter(
          ([cmd]) => (cmd as { type: string }).type === "thread.turn.start",
        ),
      ).toHaveLength(1);
      expect(system.addActiveWatch).toHaveBeenCalledOnce();
      expect(yield* restarted.pending("backend")).toEqual([]);
      yield* revoke;
      yield* Effect.flip(run("fourth"));
    }).pipe(Effect.provide(memory)),
);

it.effect(
  "queued work, running operations and a restarted consumer cannot outlive revocation",
  () =>
    Effect.gen(function* () {
      const { slots, proof, revoke } = yield* fixture("ask a worker to inspect B");
      const slot = yield* slots.reserve(
        { ...request, kind: "send", threadId: "existing", delivery: "queue" },
        proof,
      );
      expect(slot.workerId).toBe("existing");
      const check = (operation?: typeof inspect) =>
        slots.check(slot.assignmentId, slot.workerId, operation);
      yield* check(inspect);
      yield* Effect.flip(check(edit));
      yield* Effect.flip(slots.check(slot.assignmentId, "other", inspect));
      yield* revoke;
      yield* Effect.flip(check());
      yield* Effect.flip(check(inspect));
      expect(yield* slots.pending("backend")).toEqual([]);
      yield* Effect.flip(
        slots.drainCancellations("backend", () => Effect.fail(new Error("offline"))),
      );
      const restarted = yield* makeThreadAssignmentSlots;
      yield* Effect.flip(restarted.check(slot.assignmentId, slot.workerId));
      const cancelled: string[] = [];
      const drain = restarted.drainCancellations("backend", ({ assignmentId }) =>
        Effect.sync(() => {
          cancelled.push(assignmentId);
        }),
      );
      expect(yield* drain).toBe(1);
      expect(yield* drain).toBe(0);
      expect(cancelled).toEqual([slot.assignmentId]);
    }).pipe(Effect.provide(memory)),
);

it.effect(
  "unregistered scopes retain caller home and reject other roots and recursive delegation",
  () =>
    Effect.gen(function* () {
      const unregistered = Schema.decodeUnknownSync(WorkspaceDestination)({
        ...destination,
        projectId: undefined,
      });
      const { slots, proof, sql } = yield* fixture(
        "ask a worker to inspect /workspace/file",
        unregistered,
      );
      yield* Effect.flip(slots.reserve(request, proof));
      const payload = { ...request, projectId: callerProjectId };
      const slot = yield* slots.reserve(payload, proof);
      expect(slot.homeId).toBe(callerProjectId);
      yield* Effect.flip(slots.check(slot.assignmentId, slot.workerId, inspect));
      yield* sql`UPDATE workspace_tasks SET assignment_id='parent'`;
      yield* Effect.flip(slots.reserve(payload, proof));
      yield* sql`DELETE FROM projection_threads`;
      yield* Effect.flip(slots.check(slot.assignmentId, slot.workerId));
      expect(yield* slots.drainCancellations("backend", () => Effect.void)).toBe(1);
    }).pipe(Effect.provide(memory)),
);

it.effect("revocation while installing isolation stops dispatch", () =>
  Effect.gen(function* () {
    const { gate, create, revoke, system } = yield* fixture("ask a worker to inspect B");
    const isolate = ({ pickup }: AssignmentIsolation) =>
      pickup.pipe(
        Effect.andThen(revoke),
        Effect.asVoid,
        Effect.mapError(() => new Error("revoke failed")),
      );
    yield* Effect.flip(
      create("first").pipe(Effect.provideService(ThreadAssignmentGate, { ...gate, isolate })),
    );
    expect(system.dispatch).not.toHaveBeenCalled();
  }).pipe(Effect.provide(memory)),
);

it("distinguishes reporting from assignments across template and peer guidance", () => {
  const config = { host: "localhost", port: 1, threadId: "test", token: "test" };
  for (const text of [
    CROSS_PROJECT_THREAD_WRITE_GUIDANCE,
    DELEGATE_TO_HOST_TOOL_DESCRIPTION,
    renderPiOrchestrationBridgeSource(config),
    renderOrchestrationMcpServerSource(config),
  ]) {
    expect(text).toContain(EXPLICIT_ASSIGNMENT_GUIDANCE);
    expect(text).not.toContain("just do it");
  }
});

it("pins the attached-project exception to unreachable projects in the current request", () => {
  expect(EXPLICIT_ASSIGNMENT_GUIDANCE).toBe(
    "Work directly. Assign work to a new thread, an existing thread or a peer only when the user explicitly requests that assignment, with one exception: when the current request needs a project or thread the user attached in that request and you cannot reach that project from here, message a thread in that project or create one there. Otherwise never delegate because direct work failed. Other attachments, project membership, prior confirmations and open messaging lines do not authorize new work. Status checks and reporting results are not assignments.",
  );
  expect(CROSS_PROJECT_THREAD_WRITE_GUIDANCE).toContain(
    "An attached thread or project identifies a target. Beyond the unreachable-project exception above, it is not permission to change it.",
  );
  expect(CROSS_PROJECT_TARGET_TOOL_NOTE).toMatch(
    /^A thread or project in another project that the user did not attach /,
  );
});
