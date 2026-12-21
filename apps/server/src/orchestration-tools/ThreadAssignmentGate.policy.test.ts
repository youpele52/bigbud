import { expect, it } from "@effect/vitest";
import type { ChatAttachment } from "@bigbud/contracts";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  OrchestrationEventStore,
  type OrchestrationEventStoreShape,
} from "../persistence/Services/OrchestrationEventStore.ts";
import {
  admitThreadAssignment,
  ThreadAssignmentGate,
  threadAssignmentGateFor,
} from "./ThreadAssignmentGate.ts";
import { makeServerAssignmentPolicy } from "./ThreadAssignmentGate.policy.ts";
import {
  makeProofEventLog,
  messageEvent,
  projectAttachment,
  turnStartEvent,
} from "./ThreadCoordinationConfirmation.test.helpers.ts";

const caller = ThreadId.make("gate-caller");
const dropped = "dropped-project";
const elsewhere = "elsewhere-project";
const inDropped = "thread-in-dropped";
const inElsewhere = "thread-elsewhere";
const deletingInDropped = "thread-deleting-in-dropped";
const archivedInDropped = "thread-archived-in-dropped";
const assignment = "create a thread in Billing to fix the build";

/** Policy over an in-memory database and the caller's user turns, oldest request first. */
const policyAfter = Effect.fn("policyAfter")(function* (
  requests: ReadonlyArray<ReadonlyArray<ChatAttachment>>,
  options: { readonly isolated?: string } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workspace_tasks(thread_id TEXT)`;
  yield* sql`CREATE TABLE thread_assignment_slots(worker_id TEXT)`;
  yield* sql`CREATE TABLE provider_session_runtime(thread_id TEXT, resume_cursor_json TEXT)`;
  yield* sql`CREATE TABLE projection_threads(thread_id TEXT, project_id TEXT, deleted_at TEXT,
 deleting_at TEXT, archived_at TEXT)`;
  yield* sql`INSERT INTO projection_threads VALUES (${inDropped},${dropped},NULL,NULL,NULL),
 (${inElsewhere},${elsewhere},NULL,NULL,NULL),
 (${deletingInDropped},${dropped},NULL,'now',NULL),
 (${archivedInDropped},${dropped},NULL,NULL,'now')`;
  if (options.isolated !== undefined) {
    yield* sql`INSERT INTO provider_session_runtime VALUES (${options.isolated},'{"isolatedCodex":1}')`;
  }
  const log = makeProofEventLog();
  for (const attachments of requests) {
    const sequence = log.nextSequence();
    const commandId = `client-submit-${sequence}`;
    log.push(
      messageEvent({ threadId: caller, sequence, text: assignment, attachments, commandId }),
      turnStartEvent({
        threadId: caller,
        sequence: log.nextSequence(),
        messageId: `message-${sequence}`,
        commandId,
      }),
    );
  }
  const events = {
    readThreadRecentUserTurnEvents: log.reader.readThreadRecentUserTurnEvents,
  } as unknown as OrchestrationEventStoreShape;
  return yield* makeServerAssignmentPolicy.pipe(
    Effect.provideService(OrchestrationEventStore, events),
  );
});

const drop = [projectAttachment(dropped)];
const memory = NodeSqliteClient.layerMemory();

it.effect("assignment wording alone still restricts create and send", () =>
  Effect.gen(function* () {
    const policy = yield* policyAfter([[]]);
    expect(yield* policy.restricted(caller, undefined, dropped)).toBe(true);
    expect(yield* policy.restricted(caller, inDropped)).toBe(true);
  }).pipe(Effect.provide(memory)),
);

it.effect("a dropped project lets create and send into that project through, only there", () =>
  Effect.gen(function* () {
    const policy = yield* policyAfter([drop]);
    expect(yield* policy.restricted(caller, undefined, dropped)).toBe(false);
    expect(yield* policy.restricted(caller, inDropped, dropped)).toBe(false);
    // The legacy route passes no project for a send: the recipient's project is looked up.
    expect(yield* policy.restricted(caller, inDropped)).toBe(false);
    expect(yield* policy.restricted(caller, undefined, elsewhere)).toBe(true);
    expect(yield* policy.restricted(caller, inElsewhere)).toBe(true);
    expect(yield* policy.restricted(caller, "unknown-thread")).toBe(true);
    // No target project (delegate_to_host): the wording check still applies.
    expect(yield* policy.restricted(caller)).toBe(true);
  }).pipe(Effect.provide(memory)),
);

it.effect("a deleting or archived recipient in the dropped project stays restricted", () =>
  Effect.gen(function* () {
    const policy = yield* policyAfter([drop]);
    // Legacy route: no project is passed, so only a live recipient row may name the project.
    expect(yield* policy.restricted(caller, deletingInDropped)).toBe(true);
    expect(yield* policy.restricted(caller, archivedInDropped)).toBe(true);
    expect(yield* policy.restricted(caller, inDropped)).toBe(false);
  }).pipe(Effect.provide(memory)),
);

it.effect("a drop on an older message does not count", () =>
  Effect.gen(function* () {
    const policy = yield* policyAfter([drop, []]);
    expect(yield* policy.restricted(caller, undefined, dropped)).toBe(true);
  }).pipe(Effect.provide(memory)),
);

it.effect("an isolated caller or recipient is always restricted, dropped project or not", () =>
  Effect.gen(function* () {
    const isolatedCaller = yield* policyAfter([drop], { isolated: caller });
    expect(yield* isolatedCaller.restricted(caller, undefined, dropped)).toBe(true);
    expect(yield* isolatedCaller.restricted(caller, inDropped, dropped)).toBe(true);
  }).pipe(Effect.provide(memory)),
);

it.effect("an isolated recipient in the dropped project is restricted", () =>
  Effect.gen(function* () {
    const policy = yield* policyAfter([drop], { isolated: inDropped });
    expect(yield* policy.restricted(caller, inDropped, dropped)).toBe(true);
  }).pipe(Effect.provide(memory)),
);

it.effect("the gate passes the request's target project to the policy", () =>
  Effect.gen(function* () {
    const policy = yield* policyAfter([drop]);
    const gated = Effect.provideService(ThreadAssignmentGate, policy);
    expect(yield* threadAssignmentGateFor(caller, undefined, dropped).pipe(gated)).toBeNull();
    expect(yield* threadAssignmentGateFor(caller, undefined, elsewhere).pipe(gated)).toBe("deny");
    const request = {
      callerThreadId: caller,
      callerProjectId: "caller-project",
      invocationId: "invocation",
      task: "fix the build",
    };
    const create = {
      ...request,
      kind: "create" as const,
      title: "Child",
      watchForCompletion: false,
      modelSelection: undefined,
      sourceMessageId: "message-1",
    };
    const send = { ...request, kind: "send" as const, delivery: "auto" as const };
    expect(yield* admitThreadAssignment({ ...create, projectId: dropped }).pipe(gated)).toBeNull();
    expect(
      yield* admitThreadAssignment({ ...send, projectId: dropped, threadId: inDropped }).pipe(
        gated,
      ),
    ).toBeNull();
    const refused = yield* Effect.flip(
      admitThreadAssignment({ ...create, projectId: elsewhere }).pipe(gated),
    );
    expect(refused.message).toBe("Scoped worker isolation is unavailable.");
  }).pipe(Effect.provide(memory)),
);
