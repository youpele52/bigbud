import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import migrate from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { PendingTurn } from "./WorkspaceTaskAccess.types.ts";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { makeWorkspaceAccessView, type WorkspaceAnswerContext } from "./WorkspaceAccessView.ts";

const destination = Schema.decodeUnknownSync(WorkspaceDestination)({
  id: "B",
  revision: 1,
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
const read = { destination, operation: "inspect" };
const edit = { destination, operation: "edit" };
function request(n = 1, threadId = "thread") {
  return {
    backendId: "backend",
    threadId,
    origin: {
      threadId,
      commandId: `cmd-${n}`,
      messageId: `msg-${n}`,
      sourceSequence: n * 2,
      turnSequence: n * 2 + 1,
      text: "private prompt",
    },
    sessionEpoch: "epoch",
    turnId: `turn-${n}`,
    kind: "new" as const,
    grants: [read],
  };
}
function binding(task: PendingTurn, turn = request()) {
  return {
    ...turn,
    ...task,
    handle: task.handle!,
    nativeThreadId: "native",
    nativeTurnId: `native-${turn.turnId}`,
  };
}
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys=ON`;
  yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
  yield* sql`INSERT INTO projection_threads VALUES ('thread',NULL),('other',NULL)`;
  yield* migrate;
  return { sql, access: makeWorkspaceTaskAccess(sql) };
});
const memory = NodeSqliteClient.layerMemory();
const caller = { threadId: ThreadId.make("thread"), backendId: "backend" };

it.effect("projects only authenticated thread activity and revokes without claiming rollback", () =>
  Effect.gen(function* () {
    const { access, sql } = yield* setup;
    const task = yield* access.admit(request());
    const b = binding(task);
    yield* access.bind(b);
    const live = { ...b, grant: read, invocationId: "live", digest: "private digest" };
    yield* access.reserve(live);
    yield* access.dispatch(live);
    yield* access.reserve({ ...live, invocationId: "queued" });
    const ref = { ...caller, taskId: task.taskId, revision: task.revision };
    const view = makeWorkspaceAccessView(sql, access, Effect.succeed(caller));
    yield* Effect.flip(view.get({ threadId: ThreadId.make("other") }));
    yield* Effect.flip(makeWorkspaceAccessView(sql, access, Effect.succeed(null)).get(caller));
    const foreign = makeWorkspaceAccessView(
      sql,
      access,
      Effect.succeed({ ...caller, backendId: "another" }),
    );
    expect(yield* foreign.get(caller)).toEqual({
      threadId: caller.threadId,
      task: null,
      activities: [],
    });
    yield* Effect.flip(foreign.revoke(ref));
    yield* Effect.flip(view.revoke({ ...ref, revision: 2 }));
    const state = yield* view.get(caller);
    expect(state.task?.grants).toEqual([
      { operation: "inspect", scope: "file", hostIdentity: "host", path: "/workspace/file" },
    ]);
    expect(JSON.stringify(state)).not.toMatch(
      /private|handle|account|native|inode|epoch|references/,
    );
    const result = yield* view.revoke(ref);
    expect(result.task).toBeNull();
    expect(result.activities.map((a) => a.status)).toEqual(["revoked", "unknown"]);
    yield* access.settle(live, "succeeded", "private result");
    expect(
      (yield* view.get(caller)).activities.find((a) => a.invocationId === "live")?.status,
    ).toBe("succeeded");
    yield* sql`DELETE FROM projection_threads WHERE thread_id='thread'`;
    yield* Effect.flip(view.get(caller));
    expect(yield* sql`SELECT * FROM workspace_task_turns`).toHaveLength(0);
    expect(yield* sql`SELECT * FROM workspace_task_receipts`).toHaveLength(0);
  }).pipe(Effect.provide(memory)),
);

it.effect(
  "keeps choices stable across restart and accepts only a revalidated, trusted answer",
  () =>
    Effect.gen(function* () {
      const { access, sql } = yield* setup;
      const windows = {
        ...edit,
        destination: {
          ...destination,
          owner: { ...destination.owner, platform: "win32" as const },
          canonicalRoot: "C:\\src",
        },
      };
      yield* access.admit({ ...request(), kind: "question", grants: [read, windows] });
      const state = yield* makeWorkspaceAccessView(sql, access, Effect.succeed(caller)).get(caller);
      const view = makeWorkspaceAccessView(
        sql,
        makeWorkspaceTaskAccess(sql),
        Effect.succeed(caller),
      );
      expect(yield* view.get(caller)).toEqual(state);
      expect(state.task?.grants).toEqual([]);
      const question = state.task!.question!;
      const option = question.options.find((o) => o.operation === "edit")!;
      expect(option.path).toBe("C:\\src\\file");
      const input = {
        threadId: caller.threadId,
        taskId: state.task!.taskId,
        revision: state.task!.revision,
        questionId: question.questionId,
        optionId: option.optionId,
      };
      const admitted: PendingTurn[] = [];
      const context: WorkspaceAnswerContext = {
        ...request(2),
        revalidate: (grant) => Effect.succeed(grant),
        admitted: (turn) =>
          Effect.sync(() => {
            admitted.push(turn);
          }),
      };
      yield* Effect.flip(view.answer({ ...input, optionId: "invented" }, context));
      yield* Effect.flip(
        view.answer(input, {
          ...context,
          revalidate: () =>
            Effect.succeed({ ...windows, destination: { ...windows.destination, revision: 2 } }),
        }),
      );
      yield* Effect.flip(
        view.answer(input, {
          ...context,
          origin: { ...context.origin, commandId: "server:generated" },
        }),
      );
      const result = yield* view.answer(input, context);
      yield* Effect.flip(view.answer(input, context));
      expect(admitted).toHaveLength(1);
      expect(admitted[0]?.handle).toBeTruthy();
      expect(result.task?.question).toBeUndefined();
      expect(result.task?.grants).toEqual([
        { operation: "edit", scope: "file", hostIdentity: "host", path: "C:\\src\\file" },
      ]);
      expect(JSON.stringify(result)).not.toContain(admitted[0]!.handle!);
    }).pipe(Effect.provide(memory)),
);

it.effect("bounds resolved history and rejects old origins after pruning", () =>
  Effect.gen(function* () {
    const { access, sql } = yield* setup;
    const first = binding(yield* access.admit(request()));
    yield* access.bind(first);
    const live = { ...first, grant: read, invocationId: "unknown", digest: "digest" };
    yield* access.reserve(live);
    yield* access.dispatch(live);
    for (let n = 2; n <= 103; n++) yield* access.admit(request(n));
    expect(yield* sql`SELECT task_id FROM workspace_tasks`).toHaveLength(102);
    expect(yield* sql`SELECT status FROM workspace_task_receipts`).toEqual([{ status: "unknown" }]);
    yield* access.settle(live, "failed");
    yield* access.admit(request(104));
    expect(yield* sql`SELECT task_id FROM workspace_tasks`).toHaveLength(101);
    expect(yield* sql`SELECT handle FROM workspace_task_turns`).toHaveLength(101);
    expect(yield* sql`SELECT status FROM workspace_task_receipts`).toHaveLength(0);
    yield* Effect.flip(access.admit(request()));
  }).pipe(Effect.provide(memory)),
);

it.effect("admits once and fences unacknowledged, inferred, foreign and widened calls", () =>
  Effect.gen(function* () {
    const { access, sql } = yield* setup;
    const input = request();
    yield* Effect.flip(
      access.admit({ ...input, origin: { ...input.origin, commandId: "provider:fake" } }),
    );
    const task = yield* access.admit(input);
    expect(yield* access.admit(input)).toEqual(task);
    yield* Effect.flip(access.admit({ ...input, grants: [edit] }));
    const b = binding(task);
    yield* Effect.flip(access.authorize(b, read));
    yield* Effect.flip(access.bind({ ...b, nativeTurnId: "" }));
    yield* access.bind(b);
    yield* Effect.flip(access.bind(b));
    yield* access.authorize(b, read);
    for (const field of [
      "backendId",
      "threadId",
      "turnId",
      "sessionEpoch",
      "nativeThreadId",
      "nativeTurnId",
      "handle",
    ])
      yield* Effect.flip(access.authorize({ ...b, [field]: "other" }, read));
    yield* Effect.flip(access.authorize(b, edit));
    yield* Effect.flip(
      access.authorize(b, { ...read, destination: { ...destination, suffix: ["sibling"] } }),
    );
    expect(JSON.stringify(yield* sql`SELECT * FROM workspace_task_turns`)).not.toContain(
      "private prompt",
    );
  }).pipe(Effect.provide(memory)),
);

it.effect("accepts one exact challenge answer under contention and rejects stale choices", () =>
  Effect.gen(function* () {
    const { access } = yield* setup;
    const task = yield* access.admit({ ...request(), kind: "question", grants: [read, edit] });
    expect(task.handle).toBeNull();
    const answer = { ...request(2), ...task, challengeId: task.challengeId!, choice: read };
    yield* Effect.flip(
      access.answer({
        ...answer,
        choice: { ...read, destination: { ...destination, revision: 2 } },
      }),
    );
    yield* Effect.flip(access.answer({ ...answer, challengeId: "wrong" }));
    const results = yield* Effect.all(
      [access.answer(answer), access.answer(answer)].map((e) => Effect.exit(e)),
      { concurrency: 2 },
    );
    expect(results.filter((x) => x._tag === "Success")).toHaveLength(1);
    expect((yield* access.inspect(task)).grants).toEqual([read]);
    yield* access.admit(request(3));
    yield* Effect.flip(access.answer(answer));
  }).pipe(Effect.provide(memory)),
);

it.effect("narrows follow-ups, supersedes unrelated work and isolates simultaneous callers", () =>
  Effect.gen(function* () {
    const { access } = yield* setup;
    const [task, other] = yield* Effect.all(
      [access.admit({ ...request(), grants: [read, edit] }), access.admit(request(1, "other"))],
      { concurrency: 2 },
    );
    const b = binding(task);
    const second = binding(other, request(1, "other"));
    yield* access.bind(b);
    yield* access.bind(second);
    const waiting = yield* access.transition(task, "waiting");
    yield* Effect.flip(access.authorize(b, read));
    const follow = {
      ...request(2),
      kind: "continue" as const,
      taskId: task.taskId,
      revision: waiting.revision,
    };
    const continued = yield* access.admit(follow);
    expect(continued.grants).toEqual([read]);
    yield* Effect.flip(
      access.admit({
        ...follow,
        ...request(3),
        kind: "continue",
        revision: continued.revision,
        grants: [edit],
      }),
    );
    const next = yield* access.admit(request(4));
    expect((yield* access.inspect(task)).status).toBe("superseded");
    yield* Effect.flip(access.admit(request(3)));
    yield* access.transition(next, "completed");
    yield* Effect.flip(access.resume({ ...request(5), ...next }));
    yield* access.authorize(second, read);
  }).pipe(Effect.provide(memory)),
);

it.effect(
  "revalidates owner identity on restart; never redispatches uncertain or confirmed results",
  () =>
    Effect.gen(function* () {
      const { access, sql } = yield* setup;
      const task = yield* access.admit(request());
      const b = binding(task);
      yield* access.bind(b);
      const i = { ...b, grant: read, invocationId: "call", digest: "digest" };
      yield* access.reserve(i);
      yield* Effect.flip(access.reserve({ ...i, digest: "different" }));
      yield* access.dispatch(i);
      yield* Effect.flip(access.dispatch(i));
      const restarted = makeWorkspaceTaskAccess(sql);
      yield* Effect.flip(restarted.authorize(b, read));
      const turn = { ...request(2), sessionEpoch: "fresh" };
      const resume = { ...task, ...turn };
      yield* Effect.flip(
        restarted.resume({
          ...resume,
          grants: [{ ...read, destination: { ...destination, rootIdentity: "changed" } }],
        }),
      );
      const resumed = yield* restarted.resume(resume);
      const fresh = binding(resumed, turn);
      yield* restarted.bind(fresh);
      const replay = { ...i, ...fresh };
      expect((yield* restarted.reserve(replay)).status).toBe("unknown");
      yield* Effect.flip(restarted.dispatch(replay));
      yield* restarted.settle(i, "succeeded", "result");
      expect(yield* restarted.reserve(replay)).toEqual({ status: "succeeded", resultId: "result" });
      yield* Effect.flip(restarted.settle(i, "failed"));
    }).pipe(Effect.provide(memory)),
);

it.effect("revokes queued and live operations atomically and purges thread state on deletion", () =>
  Effect.gen(function* () {
    const { access, sql } = yield* setup;
    const task = yield* access.admit(request());
    const b = binding(task);
    yield* access.bind(b);
    const queued = { ...b, grant: read, invocationId: "queued", digest: "digest" };
    const live = { ...queued, invocationId: "live" };
    yield* access.reserve(queued);
    yield* access.reserve(live);
    const signal = yield* access.dispatch(live);
    yield* Effect.flip(access.admit({ ...request(2), turnId: b.turnId }));
    expect(signal.aborted).toBe(false);
    const revoked = yield* access.revoke(task);
    expect(signal.aborted).toBe(true);
    expect(revoked.revision).toBe(task.revision + 1);
    yield* Effect.flip(access.dispatch(queued));
    yield* Effect.flip(access.authorize(b, read));
    yield* access.settle(live, "succeeded", "late");
    yield* sql`UPDATE projection_threads SET deleted_at='now' WHERE thread_id='thread'`;
    expect(yield* sql`SELECT * FROM workspace_task_receipts`).toHaveLength(0);
    expect(yield* sql`SELECT * FROM workspace_task_grants`).toHaveLength(0);
    yield* Effect.flip(access.admit(request(2)));
  }).pipe(Effect.provide(memory)),
);

it.effect(
  "disabling workspace access revokes all open scopes, preserves outcomes and fences re-enable",
  () =>
    Effect.gen(function* () {
      const { access, sql } = yield* setup;
      const task = yield* access.admit(request());
      const other = yield* access.admit(request(1, "other"));
      yield* access.transition(other, "suspended");
      const b = binding(task);
      yield* access.bind(b);
      const live = { ...b, grant: read, invocationId: "live", digest: "live" };
      const done = { ...live, invocationId: "done" };
      yield* access.reserve(done);
      yield* access.dispatch(done);
      yield* access.settle(done, "succeeded", "result");
      yield* access.reserve(live);
      const signal = yield* access.dispatch(live);
      yield* access.disable;
      yield* access.disable;
      expect(signal.aborted).toBe(true);
      expect((yield* access.inspect(task)).revision).toBe(task.revision + 1);
      expect((yield* access.inspect(other)).status).toBe("revoked");
      yield* Effect.flip(access.admit(request(2)));
      const restarted = makeWorkspaceTaskAccess(sql);
      yield* Effect.flip(restarted.authorize(b, read));
      expect(yield* restarted.admit(request())).toMatchObject({ status: "revoked", handle: null });
      expect(yield* sql`SELECT status FROM workspace_task_receipts ORDER BY invocation_id`).toEqual(
        [{ status: "succeeded" }, { status: "unknown" }],
      );
      expect((yield* restarted.admit(request(2))).taskId).not.toBe(task.taskId);
    }).pipe(Effect.provide(memory)),
);
