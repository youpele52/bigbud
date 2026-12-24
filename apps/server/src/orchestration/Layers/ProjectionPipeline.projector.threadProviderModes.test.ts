import { ThreadId, type OrchestrationEvent } from "@bigbud/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { ProjectionThreadRepository } from "../../persistence/Services/ProjectionThreads.ts";
import { ProjectionThreadRepositoryLive } from "../../persistence/Layers/ProjectionThreads.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { insertProjectionThreadParent } from "../../persistence/Layers/ProjectionThread.test.helpers.ts";
import { projectThreadProviderModesEvent } from "./ProjectionPipeline.projector.threadProviderModes.ts";

const layer = it.layer(
  ProjectionThreadRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
);
const threadId = ThreadId.make("modes-thread");
const at = "2026-12-21T09:00:00.000Z";
const selection = { access: { option: "full-access" }, mode: { option: "plan" } };

const event = (type: string, payload: Record<string, unknown>) =>
  ({ type, payload: { threadId, updatedAt: at, ...payload } }) as unknown as OrchestrationEvent;

layer("SQL projection of provider modes", (it) => {
  it.effect("stores the selection, keeps it on a no-op legacy event, clears it on a change", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repository = yield* ProjectionThreadRepository;
      yield* insertProjectionThreadParent({ sql, threadId });
      const read = repository
        .getById({ threadId })
        .pipe(Effect.map((row) => Option.getOrThrow(row)));

      assert.isTrue(
        yield* projectThreadProviderModesEvent({
          event: event("thread.provider-modes-set", {
            selection,
            runtimeMode: "full-access",
            interactionMode: "plan",
          }),
          repository,
        }),
      );
      const stored = yield* read;
      assert.deepEqual(stored.providerModeSelection, selection);
      assert.equal(stored.runtimeMode, "full-access");
      assert.equal(stored.interactionMode, "plan");

      yield* projectThreadProviderModesEvent({
        event: event("thread.runtime-mode-set", { runtimeMode: "full-access" }),
        repository,
      });
      assert.deepEqual((yield* read).providerModeSelection, selection);

      yield* projectThreadProviderModesEvent({
        event: event("thread.interaction-mode-set", { interactionMode: "default" }),
        repository,
      });
      const cleared = yield* read;
      assert.isNull(cleared.providerModeSelection);
      assert.equal(cleared.interactionMode, "default");
    }),
  );

  it.effect("sets the follow flag from accessSource and keeps it for older events", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repository = yield* ProjectionThreadRepository;
      const child = ThreadId.make("follow-thread");
      yield* insertProjectionThreadParent({ sql, threadId: child });
      const follows = repository
        .getById({ threadId: child })
        .pipe(Effect.map((row) => Option.getOrThrow(row).accessFollowsParent));
      const project = (type: string, payload: Record<string, unknown>) =>
        projectThreadProviderModesEvent({
          event: { type, payload: { threadId: child, updatedAt: at, ...payload } } as never,
          repository,
        });
      assert.isTrue(yield* follows);
      yield* project("thread.runtime-mode-set", {
        runtimeMode: "approval-required",
        accessSource: "user",
      });
      assert.isFalse(yield* follows);
      // Older events carry no source and leave the flag, also through unrelated upserts.
      yield* project("thread.runtime-mode-set", { runtimeMode: "full-access" });
      yield* project("thread.interaction-mode-set", { interactionMode: "plan" });
      assert.isFalse(yield* follows);
      yield* project("thread.provider-modes-set", {
        selection,
        runtimeMode: "full-access",
        interactionMode: "plan",
        accessSource: "parent",
      });
      assert.isTrue(yield* follows);
    }),
  );

  it.effect("ignores unrelated events", () =>
    Effect.gen(function* () {
      const repository = yield* ProjectionThreadRepository;
      assert.isFalse(
        yield* projectThreadProviderModesEvent({
          event: event("thread.archived", { archivedAt: at }),
          repository,
        }),
      );
    }),
  );
});
