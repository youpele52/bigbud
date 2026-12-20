import { join } from "node:path";
import { CommandId, MessageId, ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpRouter from "effect/http/HttpRouter";
import {
  createCommands,
  createRuntime,
  engineFor,
} from "../orchestration/Layers/OrchestrationEngine.test.runtime.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { writeThreadOrchestrationToolAuth } from "../orchestration-tools/ThreadOrchestrationToolAuth.ts";
import { getThreadOrchestrationToolDispatcher } from "../orchestration-tools/ThreadOrchestrationToolDispatcher.ts";
import { getHttpServerUrl, serverTestLayer } from "../server.test.rpc.ts";
import { serverHttpTestLayer } from "../server.test.http.ts";
import { deriveServerPaths, ServerConfig } from "../startup/config.ts";
import { threadOrchestrationToolsRouteLayer } from "./http.threadTools.ts";

const caller = ThreadId.make("assignment-caller");
const other = ThreadId.make("ordinary-home");
const worker = ThreadId.make("assigned-child");
const unsupported = ThreadId.make("unsupported");
const unsupportedDetail = ThreadId.make("unsupported-detail");
const projectId = ProjectId.make("home");
const create = {
  callerThreadId: caller,
  sourceMessageId: MessageId.make("source"),
  invocationId: "create",
  title: "Child",
  task: "Delegate work",
  watchForCompletion: false,
};
const send = {
  callerThreadId: caller,
  threadId: other,
  message: "Report: start a new assignment",
  delivery: "queue" as const,
  invocationId: "send",
};
const peer = {
  callerThreadId: caller,
  tool: "delegate_to_host" as const,
  invocationId: "peer",
  arguments: { task: "Delegate work" },
};

// Real engine installation, migrated SQLite, and the same fresh Effect runtime used
// by provider callbacks. No injected gate or replacement tool dispatcher.
it.layer(serverTestLayer)("production assignment boundaries", (test) => {
  test.effect(
    "fences scoped create/send/peer before exemptions and replay, preserving home and status",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "assignment-http-" });
        const { stateDir } = yield* deriveServerPaths(baseDir, undefined);
        const runtime = createRuntime(join(baseDir, "assignment.sqlite"));
        yield* Effect.addFinalizer(() => Effect.promise(() => runtime.dispose()));
        const engine = yield* Effect.promise(() => engineFor(runtime));
        const sql = yield* Effect.promise(() =>
          runtime.runPromise(Effect.service(SqlClient.SqlClient)),
        );
        for (const command of createCommands(projectId, [
          caller,
          other,
          worker,
          unsupported,
          unsupportedDetail,
        ]))
          yield* engine.dispatch(command);
        const dispatcher = getThreadOrchestrationToolDispatcher()!;
        const token = "assignment-caller-token";
        yield* Effect.promise(() =>
          writeThreadOrchestrationToolAuth({ stateDir, threadId: caller, token }),
        );
        yield* Layer.build(
          HttpRouter.serve(threadOrchestrationToolsRouteLayer, {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(
            Layer.provide(ServerConfig.layerTest(baseDir, baseDir)),
            Layer.provide(Layer.succeed(OrchestrationEngineService, engine)),
          ),
        );
        const url = yield* getHttpServerUrl("/api/internal/thread-tools");
        const post = (body: unknown, credential = token) =>
          Effect.promise(async () => {
            const response = await fetch(url, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-bigbud-thread-tool-token": credential,
              },
              body: JSON.stringify(body),
            });
            return { status: response.status, body: await response.json() };
          });
        // The ordinary home route commits once; replay must not bypass a newly scoped caller.
        expect(yield* dispatcher.createThread!(create)).toMatchObject({ accepted: true });
        expect(yield* dispatcher.sendMessage!(send)).toMatchObject({ delivery: "queued" });
        const baseline = (yield* engine.getReadModel()).snapshotSequence;
        yield* sql`INSERT INTO workspace_tasks(task_id,backend_id,thread_id,revision,status,sequence) VALUES ('task','backend',${caller},1,'active',1)`;
        const attempted = [
          { action: "create_thread", ...create },
          { action: "send_thread_message", ...send },
          {
            action: "peer",
            peerTool: peer.tool,
            peerArguments: peer.arguments,
            invocationId: "peer",
          },
        ];
        for (const body of attempted) {
          expect((yield* post(body, "invalid")).status).toBe(401);
          expect(yield* post({ ...body, callerThreadId: other, report: true })).toMatchObject({
            status: 403,
            body: { ok: false },
          });
        }
        const run = <A>(effect: Effect.Effect<A, Error>) =>
          Effect.promise(() => Effect.runPromise(Effect.flip(effect)));
        expect((yield* run(dispatcher.createThread!(create))).message).toContain("isolation");
        expect((yield* run(dispatcher.sendMessage!(send))).message).toContain("isolation");
        expect(
          (yield* run(
            dispatcher.sendMessage!({ ...send, callerThreadId: other, threadId: caller }),
          )).message,
        ).toContain("isolation");
        expect(yield* dispatcher.peer!(peer)).toMatchObject({
          unavailable: true,
          error: { code: "action-not-allowed" },
        });
        expect((yield* post({ action: "get_status", threadId: other })).status).toBe(200);
        expect(
          (yield* post({
            action: "peer",
            peerTool: "peer_dispatch_status",
            peerArguments: { dispatchId: "check" },
          })).status,
        ).toBe(200);
        expect((yield* engine.getReadModel()).snapshotSequence).toBe(baseline);
        yield* sql`INSERT INTO thread_assignment_slots(assignment_id,backend_id,parent_task_id,caller_id,origin_json,clause_id,ordinal,parent_revision,home_id,worker_id,grants_json,payload_digest,source_id,invocation_id,created_at)
 VALUES ('assignment','backend','task',${caller},'{}','clause',1,1,${projectId},${worker},'[]','digest','source','call','now')`;
        expect(
          (yield* run(dispatcher.createThread!({ ...create, callerThreadId: worker }))).message,
        ).toContain("isolation");
        yield* sql`UPDATE workspace_tasks SET status='revoked',revision=2 WHERE task_id='task'`;
        expect(
          (yield* run(dispatcher.sendMessage!({ ...send, callerThreadId: worker }))).message,
        ).toContain("isolation");
        expect((yield* run(dispatcher.createThread!(create))).message).toContain("isolation");
        // Unsupported requests may have no admitted task at all.
        for (const [id, text] of [
          [unsupported, "Ask a worker to edit /outside/file"],
          [unsupportedDetail, "Create a thread in Target to fix main.ts and publish it"],
        ] as const) {
          yield* engine.dispatch({
            type: "thread.turn.start",
            threadId: id,
            commandId: CommandId.make(`user-request-${id}`),
            message: {
              messageId: MessageId.make(`unsupported-request-${id}`),
              role: "user",
              text,
              attachments: [],
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            createdAt: "2026-12-19T00:00:00Z",
          });
          expect(
            (yield* run(dispatcher.createThread!({ ...create, callerThreadId: id }))).message,
          ).toContain("isolation");
        }
        // Durable isolation survives a detached provider even without a task or an explicit worker clause.
        yield* sql`INSERT INTO provider_session_runtime(thread_id,provider_name,adapter_key,status,last_seen_at,resume_cursor_json) VALUES(${other},'codex','codex','stopped','now','{"isolatedCodex":true}')`;
        expect(yield* dispatcher.peer!({ ...peer, callerThreadId: other })).toMatchObject({
          error: { code: "action-not-allowed" },
        });
      }).pipe(Effect.provide(serverHttpTestLayer)),
  );
});
