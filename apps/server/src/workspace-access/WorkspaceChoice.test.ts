import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeWorkspaceTurnCoordinator } from "./WorkspaceTurnCoordinator.ts";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { ThreadId, ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { it, expect } from "@effect/vitest";
import { Effect, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  queuedPromptEvent,
  flushedEvent,
  turnStartEvent,
  messageEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import bindings from "../persistence/Migrations/204_WorkspaceChoiceBindings.ts";
import migrate from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { makeWorkspaceAccessView } from "./WorkspaceAccessView.ts";
import {
  askWorkspaceChoice,
  consumeWorkspaceChoice,
  workspaceChoiceContext,
} from "./WorkspaceChoice.ts";

const caller = { threadId: ThreadId.make("caller"), backendId: "backend" };

it.runIf(process.platform === "darwin").each(["late", "offline", "revoked", "redelivery"] as const)(
  "reopens a delayed authenticated choice and retries interrupted dispatch: %s",
  async (mode) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "choice-reopen-"));
    const filename = join(root, "state.sqlite");
    const original = turn("edit note.md in Twin", "client", "one", 2);
    const submitted: ReturnType<typeof turn>[] = [];
    let online = false;
    const fixture = (revision: number) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (revision === 1) {
          yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
          yield* sql`INSERT INTO projection_threads VALUES (${caller.threadId},NULL)`;
          yield* migrate;
          yield* bindings;
        }
        const access = makeWorkspaceTaskAccess(sql);
        const resolver = choiceResolver(root, revision);
        const view = makeWorkspaceAccessView(sql, access, Effect.succeed(caller));
        const prepare = (...turns: ReturnType<typeof turn>[]) => {
          const latest = turns.at(-1)!.start;
          const coordinator = makeWorkspaceTurnCoordinator({
            memory: {
              read: ({ scope, projectId }) =>
                Effect.succeed({ scope, projectId, content: "", updatedAt: "" }),
            },
            access,
            resolver,
            sql,
            agent: {
              agentEpoch: "epoch",
              getConnection: async () => {
                if (!online) throw new Error("offline");
                return { supportsCapability: () => true } as unknown as RemoteAgentConnection;
              },
              getWorkspaceClient: async () => {
                throw new Error("forbidden");
              },
            },
            events: {
              readThreadRecentUserTurnEvents: () =>
                Effect.succeed(turns.flatMap((t) => t.history.concat(t.start))),
            },
          });
          return coordinator.prepare({
            threadId: caller.threadId,
            messageId: latest.payload.messageId,
            sessionEpoch: revision,
            sequence: latest.sequence,
          });
        };
        if (revision === 1)
          expect((yield* prepare(original)).notice).toContain("Multiple projects");
        const task = (yield* view.get(caller)).task!;
        const question = task.question!;
        const answer = {
          ...caller,
          taskId: task.taskId,
          revision: task.revision,
          questionId: question.questionId,
          optionId: question.options[0]!.optionId,
        };
        const context = workspaceChoiceContext(
          access,
          resolver,
          {
            dispatch: (command) => {
              if (command.type !== "thread.message.submit") throw new Error("submit");
              submitted.push(
                turn(
                  command.message.text,
                  command.commandId,
                  command.message.messageId,
                  revision < 3 ? 4 : 6,
                ),
              );
              return revision === 1 ? Effect.interrupt : Effect.succeed({ sequence: 4 });
            },
          },
          answer,
        );
        return { sql, access, prepare, submit: view.answer(answer, context) };
      });
    const db = () => NodeSqliteClient.layer({ filename });
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const { submit } = yield* fixture(1);
          expect((yield* Effect.exit(submit))._tag).toBe("Failure");
        }).pipe(Effect.provide(db())),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const { submit, sql } = yield* fixture(2);
          yield* submit;
          expect(submitted[1]).toEqual(submitted[0]);
          yield* Effect.flip(submit);
          yield* sql`UPDATE workspace_choice_bindings SET created_at='2001-01-01T00:00:00Z'`;
          expect(JSON.stringify(yield* sql`SELECT * FROM workspace_choice_bindings`)).not.toContain(
            root,
          );
        }).pipe(Effect.provide(db())),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const { prepare, submit, sql, access } = yield* fixture(3);
          const first = submitted[0]!;
          const forged = turn(
            "inspect Twin",
            first.start.commandId!,
            first.start.payload.messageId,
            4,
          );
          expect((yield* prepare(original, forged)).turn).toBeNull();
          expect(yield* sql`SELECT * FROM workspace_choice_bindings`).toHaveLength(1);
          if (mode === "late") {
            online = true;
            const event = first.history[0];
            if (event?.type !== "thread.message-sent") throw new Error("message");
            const commandId = "queue-flush:v2:delayed";
            const promptId = first.start.payload.messageId;
            const queued = turn(event.payload.text, commandId, promptId, 6);
            queued.history.unshift(
              queuedPromptEvent({
                threadId: caller.threadId,
                promptId,
                commandId: first.start.commandId!,
                text: event.payload.text,
                sequence: 3,
              }),
              flushedEvent({
                threadId: caller.threadId,
                commandId,
                messageIds: [promptId],
                sequence: 4,
              }),
            );
            const accepted = yield* prepare(original, queued);
            expect(accepted.turn, accepted.notice).not.toBeNull();
            expect((yield* prepare(original, queued)).turn).toBeNull();
            expect(yield* sql`SELECT * FROM workspace_choice_bindings`).toHaveLength(0);
            accepted.turn?.admission.revoke();
            return;
          }
          if (mode === "revoked") {
            yield* access.revoke((yield* access.findOpen(caller))!.task);
            online = true;
            expect((yield* prepare(original, first)).turn).toBeNull();
            expect(yield* sql`SELECT * FROM workspace_choice_bindings`).toHaveLength(0);
            expect(yield* access.findOpen(caller)).toBeNull();
            return;
          }
          expect((yield* prepare(original, first)).turn).toBeNull();
          expect((yield* access.findOpen(caller))?.task.status).toBe("pending");
          online = true;
          if (mode === "redelivery") {
            expect(yield* sql`SELECT * FROM workspace_choice_bindings`).toHaveLength(1);
            const retried = yield* prepare(original, first);
            expect(retried.turn, retried.notice).not.toBeNull();
            retried.turn?.admission.revoke();
            return;
          }
          yield* submit;
          const next = submitted[2]!;
          expect(next.start.commandId).not.toBe(first.start.commandId);
          expect((yield* prepare(original, first)).turn).toBeNull();
          yield* sql`CREATE TRIGGER pause BEFORE INSERT ON workspace_task_turns BEGIN SELECT RAISE(ABORT,'pause'); END`;
          expect((yield* prepare(original, first, next)).turn).toBeNull();
          expect(yield* sql`SELECT * FROM workspace_choice_bindings`).toHaveLength(1);
          yield* sql`DROP TRIGGER pause`;
          const accepted = yield* prepare(original, first, next);
          expect(accepted.turn, accepted.notice).not.toBeNull();
          expect(yield* sql`SELECT * FROM workspace_choice_bindings`).toHaveLength(0);
          expect((yield* prepare(original, first, next)).turn).toBeNull();
          expect(
            (yield* prepare(
              original,
              first,
              next,
              turn("duplicate", first.start.commandId!, first.start.payload.messageId, 8),
            )).turn,
          ).toBeNull();
          const active = (yield* access.findOpen(caller))!.task;
          expect(active.status).toBe("active");
          expect(active.grants.map((g) => g.destination.revision)).toEqual([3, 3]);
          yield* Effect.flip(submit);
          accepted.turn?.admission.revoke();
        }).pipe(Effect.provide(db())),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
function turn(text: string, commandId: string, messageId: string, sequence: number) {
  const fields = { commandId, messageId, threadId: caller.threadId };
  const start = turnStartEvent({ ...fields, sequence });
  if (start.type !== "thread.turn-start-requested") throw new Error("start");
  return {
    start,
    backendId: caller.backendId,
    turnId: start.eventId,
    sessionEpoch: "1",
    history: [messageEvent({ ...fields, text, sequence: sequence - 1 })],
  };
}

function choiceResolver(root: string, bindingRevision: number) {
  const records = ["left", "right"].map((id) => {
    const workspaceRoot = join(root, id);
    if (bindingRevision === 1) {
      mkdirSync(workspaceRoot);
      writeFileSync(join(workspaceRoot, "note.md"), id);
    }
    return {
      id: ProjectId.make(id),
      projectId: ProjectId.make(id),
      title: "Twin",
      workspaceRoot,
      providerRuntimeExecutionTargetId: "local",
      workspaceExecutionTargetId: "local",
      executionTargetId: "local",
      createdAt: "",
      updatedAt: "",
      lastUsedAt: "",
      threadCount: 0,
      exceptionalThreadCount: 0,
      hasExceptionalThreads: false,
      defaultModelSelection: null,
      scripts: [],
      deletedAt: null,
      deletingAt: null,
    };
  });
  return makeWorkspaceDestinationResolver({
    local: {
      backendId: "backend",
      executionTargetId: "local",
      hostIdentity: "host",
      accountIdentity: "account",
      platform:
        process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux",
      bindingRevision,
    },
    lookupRemote: () => Effect.succeed([]),
    inspectRemote: () => Effect.die("unexpected"),
    projects: {
      getById: ({ projectId }) =>
        Effect.succeed(Option.fromNullishOr(records.find((r) => r.id === projectId))),
    },
    catalog: {
      getStartupProjectCatalog: ({ scope }) =>
        Effect.succeed({
          projects: scope === "local" ? records : [],
          remainingCount: 0,
          projectionSequence: 1,
        }),
      getProjectWorktreePaths: () => Effect.die("unexpected"),
    },
  });
}

it.effect(
  "an authenticated choice resumes only on its own user turn and grants just the chosen file",
  () =>
    Effect.gen(function* () {
      const root = mkdtempSync(join(realpathSync(tmpdir()), "workspace-choice-"));
      try {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
        yield* sql`INSERT INTO projection_threads VALUES (${caller.threadId},NULL)`;
        yield* migrate;
        yield* bindings;
        const access = makeWorkspaceTaskAccess(sql);
        const resolver = choiceResolver(root, 1);
        const view = makeWorkspaceAccessView(sql, access, Effect.succeed(caller));
        expect(
          yield* askWorkspaceChoice(
            access,
            resolver,
            turn("edit note.md in Twin", "client", "one", 2),
          ),
        ).toBe(true);
        const task = (yield* view.get(caller)).task!;
        const question = task.question!;
        expect(task.grants).toEqual([]);
        expect(question.options).toHaveLength(2);
        const answer = {
          ...caller,
          taskId: task.taskId,
          revision: task.revision,
          questionId: question.questionId,
          optionId: question.options.find((o) => o.path === join(root, "right", "note.md"))!
            .optionId,
        };
        const commands: ReturnType<typeof turn>[] = [];
        const context = workspaceChoiceContext(
          access,
          resolver,
          {
            dispatch: (command) => {
              if (command.type !== "thread.message.submit") throw new Error("submit");
              commands.push(
                turn(command.message.text, command.commandId, command.message.messageId, 4),
              );
              return Effect.succeed({ sequence: 4 });
            },
          },
          answer,
        );
        yield* Effect.flip(view.answer({ ...answer, optionId: "forged" }, context));
        yield* view.answer(answer, context);
        yield* Effect.flip(view.answer(answer, context));
        expect(commands).toHaveLength(1);
        const pending = yield* access.inspect({ ...caller, taskId: task.taskId });
        expect(pending.status).toBe("pending");
        expect(
          yield* consumeWorkspaceChoice(
            access,
            resolver,
            turn("yes", "client2", "two", 4),
            pending,
          ),
        ).toBeNull();
        const selected = yield* consumeWorkspaceChoice(access, resolver, commands[0]!, pending);
        expect(selected?.task.grants.map((g) => g.operation).toSorted()).toEqual([
          "inspect",
          "propose",
        ]);
        expect(selected?.selected[0]?.destination.projectId).toBe("right");
        expect(yield* consumeWorkspaceChoice(access, resolver, commands[0]!, pending)).toBeNull();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
