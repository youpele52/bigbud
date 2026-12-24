import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, MessageId, ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpRouter from "effect/http/HttpRouter";
import {
  createCommands,
  engineFor,
  orchestrationTestLayer,
} from "../orchestration/Layers/OrchestrationEngine.test.runtime.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ThreadCoordinationGrantsLive } from "../orchestration-tools/Layers/ThreadCoordinationGrants.ts";
import { writeThreadOrchestrationToolAuth } from "../orchestration-tools/ThreadOrchestrationToolAuth.ts";
import { projectAttachment } from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import { makeSqlitePersistenceLive } from "../persistence/Layers/Sqlite.ts";
import { getHttpServerUrl, serverTestLayer } from "../server.test.rpc.ts";
import { serverHttpTestLayer } from "../server.test.http.ts";
import { deriveServerPaths, ServerConfig } from "../startup/config.ts";
import { threadOrchestrationToolsRouteLayer } from "./http.threadTools.ts";

const caller = ThreadId.make("drop-caller");
const homeThread = ThreadId.make("drop-home-thread");
const droppedThread = ThreadId.make("drop-recipient");
const deletedThread = ThreadId.make("drop-deleted-recipient");
const homeProject = ProjectId.make("drop-home");
const droppedProject = ProjectId.make("drop-target");
const isolationRefusal = { ok: false, message: "Scoped worker isolation is unavailable." };

/** The engine test runtime plus the coordination grants a cross-project tool call needs. */
const createRuntime = (dbPath: string) =>
  ManagedRuntime.make(
    orchestrationTestLayer(process.cwd()).pipe(
      Layer.provideMerge(ThreadCoordinationGrantsLive),
      Layer.provideMerge(makeSqlitePersistenceLive(dbPath).pipe(Layer.provide(NodeServices.layer))),
    ),
  );

// Real engine, migrated SQLite and the production assignment policy behind the legacy route.
// The caller's latest request has assignment wording, so only the dropped project gets through.
it.layer(serverTestLayer)("legacy route assignment gate with a dropped project", (test) => {
  test.effect("admits only create/send into the dropped project, never a deleted recipient", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "assignment-drop-http-" });
      const { stateDir } = yield* deriveServerPaths(baseDir, undefined);
      const runtime = createRuntime(join(baseDir, "assignment.sqlite"));
      yield* Effect.addFinalizer(() => Effect.promise(() => runtime.dispose()));
      const engine = yield* Effect.promise(() => engineFor(runtime));
      const sql = yield* Effect.promise(() =>
        runtime.runPromise(Effect.service(SqlClient.SqlClient)),
      );
      for (const command of [
        ...createCommands(homeProject, [caller, homeThread]),
        ...createCommands(droppedProject, [droppedThread, deletedThread]),
      ])
        yield* engine.dispatch(command);
      yield* engine.dispatch({
        type: "thread.turn.start",
        threadId: caller,
        commandId: CommandId.make("drop-user-request"),
        message: {
          messageId: MessageId.make("drop-user-message"),
          role: "user",
          text: "Create a thread in Target to fix main.ts and publish it",
          attachments: [projectAttachment(droppedProject, "Client label")],
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdAt: "2026-12-19T00:00:00Z",
      });
      yield* sql`UPDATE projection_threads SET deleted_at = '2026-12-20T00:00:00Z'
 WHERE thread_id = ${deletedThread}`;
      const token = "drop-caller-token";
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
      const post = (body: Record<string, unknown>) =>
        Effect.promise(async () => {
          const response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", "x-bigbud-thread-tool-token": token },
            body: JSON.stringify(body),
          });
          return { status: response.status, body: await response.json() };
        });
      const create = (invocationId: string, projectId?: string) =>
        post({
          action: "create_thread",
          title: "Child",
          task: "Fix main.ts",
          sourceMessageId: "drop-user-message",
          invocationId,
          watchForCompletion: false,
          ...(projectId === undefined ? {} : { projectId }),
        });
      const send = (threadId: string, invocationId: string) =>
        post({
          action: "send_thread_message",
          threadId,
          message: "Please fix main.ts",
          delivery: "queue",
          invocationId,
        });

      // The route passes the dropped project to the gate: the create gets past it.
      expect(yield* create("create-dropped", droppedProject)).toMatchObject({
        status: 200,
        body: { ok: true, result: { accepted: true } },
      });
      // Another project, or no project at all, still meets the assignment-wording refusal.
      expect(yield* create("create-home", homeProject)).toMatchObject({
        status: 403,
        body: isolationRefusal,
      });
      expect(yield* create("create-unscoped")).toMatchObject({
        status: 403,
        body: isolationRefusal,
      });
      // A send carries no project: the gate looks up the recipient's project instead.
      expect(yield* send(droppedThread, "send-dropped")).toMatchObject({
        status: 200,
        body: { ok: true, result: { delivery: "queued" } },
      });
      expect(yield* send(homeThread, "send-home")).toMatchObject({
        status: 403,
        body: isolationRefusal,
      });
      // A deleted recipient has no live project, so the drop never admits it.
      expect(yield* send(deletedThread, "send-deleted")).toMatchObject({
        status: 403,
        body: isolationRefusal,
      });
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );
});
