import { MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import type { WorkspaceDestinationOwner } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { Effect, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, it } from "@effect/vitest";
import {
  turnStartEvent,
  messageEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import tasks from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { makeWorkspaceTurnCoordinator } from "./WorkspaceTurnCoordinator.ts";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";

const caller = { threadId: ThreadId.make("fixture"), backendId: "backend" };
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
  yield* sql`INSERT INTO projection_threads VALUES (${caller.threadId},NULL)`;
  yield* tasks;
  const access = makeWorkspaceTaskAccess(sql);
  const state = {
    online: true,
    root: "root",
    owner: {
      backendId: "backend",
      executionTargetId: "ssh:host=fixture&transport=agent",
      hostIdentity: "host",
      accountIdentity: "uid:1000",
      platform: "linux",
      bindingRevision: 1,
    } satisfies WorkspaceDestinationOwner,
  };
  const connection = { supportsCapability: () => true } as unknown as RemoteAgentConnection;
  const resolver = makeWorkspaceDestinationResolver({
    local: {
      ...state.owner,
      executionTargetId: "local",
      hostIdentity: "desktop",
      platform: "darwin",
    },
    lookupRemote: () =>
      state.online ? Effect.succeed([state.owner]) : Effect.fail("offline" as const),
    inspectRemote: ({ owner, scope }) =>
      Effect.succeed({
        owner,
        scope,
        canonicalRoot: "/app",
        rootIdentity: state.root,
        leafIdentity: "leaf",
        suffix: ["file"],
      }),
    currentRemote: () =>
      state.online
        ? {
            connection,
            agentEpoch: String(state.owner.bindingRevision),
            transport: "remote-agent",
            owner: state.owner,
          }
        : undefined,
    projects: { getById: () => Effect.succeed(Option.none()) },
    catalog: {
      getStartupProjectCatalog: () =>
        Effect.succeed({ projectionSequence: 1, remainingCount: 0, projects: [] }),
      getProjectWorktreePaths: () => Effect.die("unexpected"),
    },
  });
  const history: OrchestrationEvent[] = [];
  const runtime = makeWorkspaceTurnCoordinator({
    access,
    resolver,
    events: { readThreadRecentUserTurnEvents: () => Effect.succeed(history) },
    agent: {
      getConnection: async () => {
        throw new Error("local fallback");
      },
      getWorkspaceClient: async () => {
        throw new Error("legacy fallback");
      },
    },
  });
  const send = Effect.fn("fixture.send")(function* (text: string) {
    const sequence = history.length + 2;
    const event = {
      threadId: caller.threadId,
      commandId: `cmd-${sequence}`,
      messageId: MessageId.make(`msg-${sequence}`),
    };
    history.push(
      messageEvent({ ...event, sequence: sequence - 1, text }),
      turnStartEvent({ ...event, sequence }),
    );
    const result = yield* runtime.prepare({ ...event, sequence, sessionEpoch: 1 });
    return { ...result, active: yield* access.findOpen(caller) };
  });
  const first = yield* send("read /app/file on fixture");
  expect(first.turn).not.toBeNull();
  state.online = false;
  for (let n = 0; n < 2; n++) {
    const paused = yield* send("continue");
    expect(paused.active?.task.status).toBe("suspended");
    expect(paused.active?.task.grants).toEqual(first.active?.task.grants);
    expect(paused.turn).toBeNull();
  }
  state.owner = { ...state.owner, bindingRevision: 2 };
  return { state, send, first };
});
for (const mode of ["reconnect", "host", "account", "root", "unrelated"]) {
  it.effect(`retains a suspended task only for a matching continuation: ${mode}`, () =>
    Effect.gen(function* () {
      const { state, send, first } = yield* setup;
      if (mode === "unrelated") yield* send("what is the weather?");
      if (mode === "host") state.owner.hostIdentity = "different";
      if (mode === "account") state.owner.accountIdentity = "different";
      if (mode === "root") state.root = "different";
      state.online = true;
      const result = yield* send("continue");
      if (mode === "reconnect") {
        expect(result.turn).not.toBeNull();
        expect(result.active?.task.taskId).toBe(first.active?.task.taskId);
        expect(result.active?.task.grants[0]?.destination.owner.bindingRevision).toBe(2);
      } else {
        expect(result.turn).toBeNull();
        expect(result.active).toBeNull();
      }
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
  );
}
