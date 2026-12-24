import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { WsRpcGroup } from "@bigbud/contracts/server/rpc.ts";
import { MobileWsRpcGroup } from "@bigbud/contracts/server/rpc.mobile.ts";
import {
  WORKSPACE_ACCESS_METHODS as methods,
  WorkspaceAccessAuthority,
} from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import migrate from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import { stageWorkspaceProposal } from "../workspace-access/WorkspaceProposal.ts";
import { WorkspaceAccessAnswerAdmission } from "../workspace-access/WorkspaceAccessView.runtime.ts";
import {
  WorkspaceTaskAccess,
  WorkspaceTaskAccessLive,
} from "../workspace-access/WorkspaceTaskAccess.ts";
import {
  makeWorkspaceDestinationResolver,
  WorkspaceDestinationResolver,
} from "../workspace-access/WorkspaceDestinationResolver.ts";
import { makeWorkspaceAccessAuthority } from "./wsWorkspaceAccessAuthority.ts";
import { makeWsRpcWorkspaceAccessHandlers } from "./wsRpcHandlers.workspaceAccess.ts";
import type { WsRpcContext } from "./wsRpcContext.ts";

const threadId = ThreadId.make("thread");
const owner = {
  backendId: "backend",
  executionTargetId: "local",
  hostIdentity: "host",
  accountIdentity: "account",
  platform: "linux" as const,
  bindingRevision: 1,
};
const resolver = makeWorkspaceDestinationResolver({
  local: owner,
  lookupRemote: () => Effect.succeed([]),
  inspectRemote: () => Effect.fail("unavailable" as const),
  projects: { getById: () => Effect.succeed(Option.none()) },
  catalog: {
    getStartupProjectCatalog: () =>
      Effect.succeed({ projectionSequence: 1, remainingCount: 0, projects: [] }),
    getProjectWorktreePaths: () => Effect.die("unexpected"),
  },
});
const grant = {
  operation: "inspect",
  destination: Schema.decodeUnknownSync(WorkspaceDestination)({
    id: "B",
    owner,
    revision: 1,
    canonicalRoot: "/workspace",
    rootIdentity: "inode",
    scope: "file",
    suffix: ["file"],
    leafIdentity: "leaf",
  }),
};
const request = (n: number) => ({
  threadId,
  backendId: owner.backendId,
  kind: "new" as const,
  grants: [grant],
  sessionEpoch: "trusted",
  turnId: `turn-${n}`,
  origin: {
    threadId,
    commandId: `cmd-${n}`,
    messageId: `message-${n}`,
    sourceSequence: n * 2,
    turnSequence: n * 2 + 1,
  },
});
const services = WorkspaceTaskAccessLive.pipe(
  Layer.provideMerge(NodeSqliteClient.layerMemory()),
  Layer.provideMerge(Layer.succeed(WorkspaceDestinationResolver, resolver)),
);
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY, deleted_at TEXT)`;
  yield* sql`INSERT INTO projection_threads VALUES (${threadId},NULL)`;
  yield* migrate;
  const access = yield* WorkspaceTaskAccess;
  let active = true;
  const orchestrationEngine = {
    resolveThreadOwnership: () =>
      Effect.sync(() => ({
        status: active ? ("active" as const) : ("archived" as const),
        threadId,
        projectId: ProjectId.make("project"),
        serverEpoch: "1",
        canonicalRevision: 1,
      })),
  } satisfies Pick<WsRpcContext["orchestrationEngine"], "resolveThreadOwnership">;
  const handlers = yield* makeWsRpcWorkspaceAccessHandlers({ orchestrationEngine });
  return {
    sql,
    access,
    handlers,
    orchestrationEngine,
    archive: () => {
      active = false;
    },
  };
});

it("requires a verified desktop socket, never forged headers, remote routers or mobile RPCs", () => {
  const guard = makeWorkspaceAccessAuthority();
  const forged = Headers.fromInput({ "x-bigbud-workspace-access": "forged" });
  const trusted = {
    authorized: true,
    mode: "desktop",
    tokenRequired: true,
    remoteClientRouter: false,
  };
  expect(guard.allowed(forged)).toBe(false);
  const headers = guard.authorizeHeaders(forged, trusted);
  expect(guard.allowed(headers)).toBe(true);
  expect(makeWorkspaceAccessAuthority().allowed(headers)).toBe(false);
  for (const overrides of [
    { mode: "web" },
    { mode: "remote" },
    { tokenRequired: false },
    { authorized: false },
    { remoteClientRouter: true },
  ])
    expect(guard.allowed(guard.authorizeHeaders(headers, { ...trusted, ...overrides }))).toBe(
      false,
    );
  for (const name of Object.values(methods)) {
    expect(WsRpcGroup.requests.get(name)?.middlewares).toContain(WorkspaceAccessAuthority);
    expect([...MobileWsRpcGroup.requests.keys()]).not.toContain(name);
  }
});

it.effect(
  "uses the same live task service, rechecks canonical ownership and invalidates after commit",
  () =>
    Effect.gen(function* () {
      const { access, handlers, archive } = yield* setup;
      expect(yield* handlers[methods.get]({ threadId })).toBeNull();
      const task = yield* access.admit(request(1));
      const ref = { threadId, taskId: task.taskId, revision: task.revision };
      expect((yield* handlers[methods.get]({ threadId }))?.task?.taskId).toBe(task.taskId);
      const events = yield* handlers[methods.subscribe]({ threadId }).pipe(
        Stream.take(2),
        Stream.mapEffect((event, index) =>
          Effect.gen(function* () {
            expect(event).toEqual({ threadId });
            if (!index) yield* access.transition(task, "waiting");
            return event;
          }),
        ),
        Stream.runCollect,
      );
      expect(events).toHaveLength(2);
      yield* Effect.flip(handlers[methods.revoke](ref));
      const current = { ...ref, revision: 2 };
      expect((yield* handlers[methods.revoke](current))?.task).toBeNull();
      const next = yield* access.admit(request(2));
      archive();
      expect(yield* handlers[methods.get]({ threadId })).toBeNull();
      yield* Effect.flip(
        handlers[methods.revoke]({ ...current, taskId: next.taskId, revision: 1 }),
      );
      expect((yield* access.inspect(next)).status).toBe("active");
    }).pipe(Effect.provide(services)),
);

it.effect(
  "invalidates after successful settlement and revoke, returning the latest complete shared snapshot",
  () =>
    Effect.gen(function* () {
      const { handlers, access } = yield* setup;
      const proposalGrant = { ...grant, operation: "propose" };
      const input = { ...request(1), grants: [proposalGrant] };
      const task = yield* access.admit(input);
      const invocation = {
        ...input,
        ...task,
        handle: task.handle!,
        nativeThreadId: "native-thread",
        nativeTurnId: "native-turn",
        grant: proposalGrant,
        invocationId: "invocation",
        digest: "digest",
      };
      yield* access.bind(invocation);
      yield* access.reserve(invocation);
      yield* access.dispatch(invocation);
      const stage = (replacement: string) =>
        stageWorkspaceProposal(
          access,
          task,
          proposalGrant,
          "version",
          Buffer.from("original"),
          replacement,
        );
      expect(stage("previous")).toBe(true);
      const states = yield* handlers[methods.subscribe]({ threadId }).pipe(
        Stream.take(3),
        Stream.mapEffect((event, index) =>
          Effect.gen(function* () {
            expect(event).toEqual({ threadId });
            const current = yield* handlers[methods.get](event);
            if (index === 0) {
              expect(current?.proposal?.replacement).toBe("previous");
              expect(stage("latest")).toBe(true);
              yield* access.settle(invocation, "succeeded", "result-1");
            } else if (index === 1) {
              expect(current?.proposal).toEqual({
                hostIdentity: owner.hostIdentity,
                path: "/workspace/file",
                version: "version",
                original: "original",
                replacement: "latest",
              });
              const revoked = yield* handlers[methods.revoke]({
                threadId,
                taskId: task.taskId,
                revision: task.revision,
              });
              expect(revoked?.proposal).toBeUndefined();
            } else expect(current?.proposal).toBeUndefined();
            return { task: current?.task?.status ?? null, status: current?.activities[0]?.status };
          }),
        ),
        Stream.runCollect,
      );
      expect(states).toEqual([
        { task: "active", status: "dispatched" },
        { task: "active", status: "succeeded" },
        { task: null, status: "succeeded" },
      ]);
    }).pipe(Effect.provide(services)),
);

it.effect(
  "denies client-supplied origins and stale options, dispatches only a trusted answer once",
  () =>
    Effect.gen(function* () {
      const { handlers, access, orchestrationEngine, sql } = yield* setup;
      const task = yield* access.admit({ ...request(1), kind: "question" });
      expect((yield* handlers[methods.get]({ threadId }))?.task?.question).toBeUndefined();
      let calls = 0;
      const trusted = yield* makeWsRpcWorkspaceAccessHandlers({ orchestrationEngine }).pipe(
        Effect.provideService(WorkspaceAccessAnswerAdmission, {
          answerContext: (selector) => {
            expect(selector.backendId).toBe("backend");
            expect(selector).not.toHaveProperty("origin");
            return Effect.succeed({
              ...request(2),
              revalidate: (choice) => Effect.succeed(choice),
              admitted: () =>
                Effect.sync(() => {
                  calls++;
                }),
            });
          },
        }),
      );
      const question = (yield* trusted[methods.get]({ threadId }))!.task!.question!;
      const input = {
        threadId,
        taskId: task.taskId,
        revision: 1,
        questionId: question.questionId,
        optionId: question.options[0]!.optionId,
        origin: request(4).origin,
        sessionEpoch: "forged",
        backendId: "other",
      };
      yield* Effect.flip(handlers[methods.answer](input));
      yield* Effect.flip(trusted[methods.answer]({ ...input, optionId: "stale" }));
      const result = yield* trusted[methods.answer](input);
      expect(result?.task?.status).toBe("active");
      expect(JSON.stringify(result)).not.toContain("handle");
      yield* Effect.flip(trusted[methods.answer](input));
      expect(calls).toBe(1);
      expect(
        yield* sql`SELECT command_id,session_epoch FROM workspace_task_turns WHERE revision=2`,
      ).toEqual([{ command_id: "cmd-2", session_epoch: "trusted" }]);
    }).pipe(Effect.provide(services)),
);
