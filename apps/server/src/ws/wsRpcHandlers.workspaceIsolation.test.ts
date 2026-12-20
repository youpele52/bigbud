import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  WORKSPACE_ACCESS_METHODS as methods,
  WorkspaceIsolationGet,
} from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import {
  makeWorkspaceIsolationSelection,
  WorkspaceIsolationSelection,
} from "../workspace-access/WorkspaceIsolationSelection.ts";
import { makeWsRpcWorkspaceIsolationHandlers } from "./wsRpcHandlers.workspaceIsolation.ts";

const draft = ThreadId.make("draft");
const persisted = ThreadId.make("persisted");
const other = ThreadId.make("other");
const projectId = ProjectId.make("project");
const unavailable = { available: false, selected: false };
const config = {
  platform: "darwin" as const,
  arch: "arm64",
  env: {
    BIGBUD_ISOLATED_CODEX_RESPONSES_URL: "http://127.0.0.1:4455/v1",
    BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN: "http://127.0.0.1:4456",
    BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL: "http://127.0.0.1:4457/v1",
    BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN: "http://127.0.0.1:4458",
  },
};
const endpoints = {
  claudeAgent: config.env.BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN,
  copilot: config.env.BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL,
  pi: config.env.BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN,
} as const;
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const selection = makeWorkspaceIsolationSelection(config);
  const live = new Set<ThreadId>();
  const context: Parameters<typeof makeWsRpcWorkspaceIsolationHandlers>[0] = {
    orchestrationEngine: {
      withWorkspaceBarrier: (effect) => effect,
      resolveThreadOwnership: (threadId) => {
        const base = { threadId, canonicalRevision: 1, serverEpoch: "1" };
        return Effect.succeed(
          threadId === persisted
            ? { ...base, status: "active" as const, projectId }
            : {
                ...base,
                status: "absent" as const,
                reusePolicy: "canonical-identity-unclaimed" as const,
              },
        );
      },
    },
    providerService: {
      listSessions: () => Effect.succeed([...live].map((threadId) => ({ threadId }))),
    },
  };
  const handlers = yield* makeWsRpcWorkspaceIsolationHandlers(context).pipe(
    Effect.provideService(WorkspaceIsolationSelection, selection),
  );
  return { sql, handlers, selection, context, live };
});

it("rejects whitespace aliases instead of silently normalizing IDs", () => {
  expect(() => Schema.decodeUnknownSync(WorkspaceIsolationGet)({ threadId: " draft " })).toThrow();
  for (const provider of ["claude", "cliProxy", "copilot ", "custom"])
    expect(() =>
      Schema.decodeUnknownSync(WorkspaceIsolationGet)({ threadId: draft, provider }),
    ).toThrow();
});

it.layer(SqlitePersistenceMemory)("desktop draft isolation", (test) => {
  for (const provider of ["claudeAgent", "copilot", "pi"] as const)
    test.effect(`confirms ${provider} without transferring or disclosing the endpoint`, () =>
      Effect.gen(function* () {
        const { handlers, selection } = yield* setup;
        const threadId = ThreadId.make(`draft-${provider}`);
        const request = { threadId, provider, selected: true, endpoint: "http://client.invalid" };
        expect(yield* handlers[methods.isolation](request)).toEqual({
          available: true,
          provider,
          selected: false,
        });
        expect(yield* handlers[methods.selectIsolation](request)).toEqual({
          available: true,
          provider,
          selected: true,
        });
        expect(selection.endpointFor(provider)).toBe(endpoints[provider]);
        for (const selected of [false, true])
          expect(
            yield* handlers[methods.selectIsolation]({ threadId, selected, provider: "codex" }),
          ).toMatchObject({ available: false });
        expect(selection.providerFor(threadId)).toBe(provider);
        expect(yield* handlers[methods.selectIsolation]({ ...request, selected: false })).toEqual({
          available: true,
          provider,
          selected: false,
        });
      }),
    );
  test.effect(
    "durably confirms before replying, rejects stale disable after accepted send and keeps rollback restrictive",
    () =>
      Effect.gen(function* () {
        const { sql, handlers, context } = yield* setup;
        const threadId = ThreadId.make("durable-draft");
        const request = { threadId, provider: "copilot" as const, selected: true };
        expect(yield* handlers[methods.selectIsolation](request)).toEqual({
          available: true,
          provider: "copilot",
          selected: true,
        });
        expect(
          yield* sql`SELECT * FROM workspace_isolation_fences WHERE thread_id=${threadId}`,
        ).toEqual([{ thread_id: threadId, provider: "copilot" }]);
        const reload = Effect.fn("reload")(function* (rollback: boolean) {
          const restored = makeWorkspaceIsolationSelection({
            ...config,
            env: { ...config.env, BIGBUD_DISABLE_WORKSPACE_ACCESS: rollback ? "1" : "0" },
          });
          yield* restored.hydrate(sql);
          return yield* makeWsRpcWorkspaceIsolationHandlers(context).pipe(
            Effect.provideService(WorkspaceIsolationSelection, restored),
          );
        });
        const disabled = yield* reload(true);
        expect(yield* disabled[methods.isolation](request)).toEqual(unavailable);
        expect(yield* disabled[methods.selectIsolation]({ ...request, selected: false })).toEqual(
          unavailable,
        );
        const restored = yield* reload(false);
        expect(yield* restored[methods.isolation](request)).toEqual({
          available: true,
          provider: "copilot",
          selected: true,
        });
        // The durable event may be ahead of the session projection on restart.
        yield* sql`INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json)
      VALUES('isolated-start','thread',${threadId},1,'thread.turn-start-requested','now','user','{}','{}')`;
        expect(yield* restored[methods.selectIsolation]({ ...request, selected: false })).toEqual(
          unavailable,
        );
        expect(
          yield* sql`SELECT provider FROM workspace_isolation_fences WHERE thread_id=${threadId}`,
        ).toEqual([{ provider: "copilot" }]);
      }),
  );
  test.effect(
    "allows only exact, tentative choices before persistence and refuses changes after activation",
    () =>
      Effect.gen(function* () {
        const { handlers, selection, context } = yield* setup;
        const forged = {
          threadId: draft,
          selected: true,
          endpoint: "http://other:9999/v1",
          backendId: "client",
          provider: "codex" as const,
        };
        const missing = yield* makeWsRpcWorkspaceIsolationHandlers(context);
        expect(yield* missing[methods.selectIsolation](forged)).toEqual(unavailable);
        expect(yield* handlers[methods.isolation](forged)).toEqual({
          provider: "codex",
          available: true,
          selected: false,
        });
        expect(yield* handlers[methods.selectIsolation](forged)).toEqual({
          provider: "codex",
          available: true,
          selected: true,
        });
        expect(selection.endpoint).toBe(config.env.BIGBUD_ISOLATED_CODEX_RESPONSES_URL);
        expect(yield* handlers[methods.isolation]({ threadId: other })).toEqual({
          available: true,
          selected: false,
        });
        expect(
          yield* handlers[methods.selectIsolation]({ threadId: draft, selected: false }),
        ).toEqual({ available: true, selected: false });
        expect(selection.selected(draft)).toBe(false);
        yield* handlers[methods.selectIsolation](forged);
        expect(selection.activate(draft)).toBe(true);
        expect(
          yield* handlers[methods.selectIsolation]({ threadId: draft, selected: false }),
        ).toEqual(unavailable);
        expect(selection.selected(draft)).toBe(true);
      }),
  );
  test.effect(
    "refuses live provider sessions and durable runtime history even for an otherwise unknown ID",
    () =>
      Effect.gen(function* () {
        const { sql, handlers, live, selection } = yield* setup;
        live.add(draft);
        expect(
          yield* handlers[methods.selectIsolation]({ threadId: draft, selected: true }),
        ).toEqual(unavailable);
        live.delete(draft);
        yield* sql`INSERT INTO provider_session_runtime(thread_id,provider_name,adapter_key,status,last_seen_at) VALUES(${draft},'codex','codex','stopped','now')`;
        expect(
          yield* handlers[methods.selectIsolation]({ threadId: draft, selected: true }),
        ).toEqual(unavailable);
        expect(selection.selected(draft)).toBe(false);
      }),
  );
  test.effect(
    "distinguishes established private sessions from draft choices on a cold desktop",
    () =>
      Effect.gen(function* () {
        const { sql, handlers } = yield* setup;
        yield* sql`DELETE FROM projection_threads WHERE thread_id=${persisted}`;
        yield* sql`DELETE FROM projection_projects WHERE project_id=${projectId}`;
        yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES(${projectId},'test','/repo','[]','now','now')`;
        yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,runtime_mode,interaction_mode,created_at,updated_at) VALUES(${persisted},${projectId},'test','{"provider":"copilot","model":"test"}','approval-required','default','now','now')`;
        const request = { threadId: persisted, provider: "copilot" as const };
        yield* sql`INSERT INTO provider_session_runtime(thread_id,provider_name,adapter_key,runtime_mode,resume_cursor_json,status,last_seen_at) VALUES(${persisted},'copilot','copilot','approval-required','{"isolatedCopilot":true}','stopped','now')`;
        expect(yield* handlers[methods.isolation](request)).toEqual({
          available: false,
          selected: true,
          provider: "copilot",
          established: true,
        });
        expect(yield* handlers[methods.isolation]({ ...request, provider: "codex" })).toEqual(
          unavailable,
        );
        expect(yield* handlers[methods.selectIsolation]({ ...request, selected: false })).toEqual(
          unavailable,
        );
        yield* sql`UPDATE projection_threads SET archived_at='now' WHERE thread_id=${persisted}`;
        expect(yield* handlers[methods.isolation](request)).toEqual(unavailable);
        yield* sql`DELETE FROM provider_session_runtime WHERE thread_id=${persisted}`;
        yield* sql`DELETE FROM projection_threads WHERE thread_id=${persisted}`;
        yield* sql`DELETE FROM projection_projects WHERE project_id=${projectId}`;
      }),
  );
  test.effect(
    "checks persisted draft provider, mode, owner and existing turns before selection",
    () =>
      Effect.gen(function* () {
        const { sql, handlers, selection } = yield* setup;
        const input = { threadId: persisted, selected: true };
        yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES(${projectId},'test','/repo','[]','now','now')`;
        yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,runtime_mode,interaction_mode,created_at,updated_at) VALUES(${persisted},${projectId},'test','{"provider":"claude","model":"test"}','approval-required','default','now','now')`;
        expect(yield* handlers[methods.selectIsolation](input)).toEqual(unavailable);
        yield* sql`UPDATE projection_threads SET model_selection_json='{"provider":"codex","model":"test"}',runtime_mode='full-access' WHERE thread_id=${persisted}`;
        expect(yield* handlers[methods.selectIsolation](input)).toEqual(unavailable);
        yield* sql`UPDATE projection_threads SET runtime_mode='approval-required',workspace_execution_target_id='ssh:host' WHERE thread_id=${persisted}`;
        expect(yield* handlers[methods.selectIsolation](input)).toEqual(unavailable);
        yield* sql`UPDATE projection_threads SET workspace_execution_target_id='local' WHERE thread_id=${persisted}`;
        expect(yield* handlers[methods.isolation](input)).toEqual({
          available: true,
          selected: false,
        });
        yield* sql`UPDATE projection_threads SET latest_turn_id='started' WHERE thread_id=${persisted}`;
        expect(yield* handlers[methods.selectIsolation](input)).toEqual(unavailable);
        expect(selection.selected(persisted)).toBe(false);
      }),
  );
});
