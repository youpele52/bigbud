import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas";
import * as SqlClient from "effect/sql/SqlClient";
import { expect } from "vitest";
import { ProjectionTurnRepositoryLive } from "../../../persistence/Layers/ProjectionTurns.ts";
import { SqlitePersistenceMemory } from "../../../persistence/Layers/Sqlite.ts";
import { ProjectionTurnRepository } from "../../../persistence/Services/ProjectionTurns.ts";
import { makeV2ProviderTurnLookup } from "./Application.providerTurns.ts";

it.layer(Layer.provideMerge(ProjectionTurnRepositoryLive, SqlitePersistenceMemory))((it) => {
  it.effect("reports only a persisted, finished turn as completed", () =>
    Effect.gen(function* () {
      const turns = yield* ProjectionTurnRepository;
      const completed = (yield* makeV2ProviderTurnLookup())!;
      const threadId = ThreadId.make("lookup-thread");
      const at = "2026-01-01T00:00:00.000Z";
      const sql = yield* SqlClient.SqlClient;
      // The turn table references its thread; the parent rows are irrelevant to the lookup.
      yield* sql`PRAGMA foreign_keys = OFF`;
      const row = (turnId: string, state: "running" | "completed") =>
        turns.upsertByTurnId({
          threadId,
          turnId: TurnId.make(turnId),
          pendingMessageId: null,
          sourceProposedPlanThreadId: null,
          sourceProposedPlanId: null,
          assistantMessageId: null,
          state,
          requestedAt: at,
          startedAt: at,
          completedAt: state === "completed" ? at : null,
          checkpointTurnCount: null,
          checkpointRef: null,
          checkpointStatus: null,
          checkpointFiles: [],
        });
      yield* row("done", "completed");
      yield* row("open", "running");
      for (const [turnId, expected] of [
        ["done", true],
        ["open", false],
        ["unknown", false],
      ] as const)
        expect(yield* Effect.promise(() => completed(threadId, TurnId.make(turnId)))).toBe(
          expected,
        );
    }),
  );
});
