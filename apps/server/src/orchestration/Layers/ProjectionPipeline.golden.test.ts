import { OrchestrationEvent } from "@bigbud/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { PROJECTION_REPLAY_VERSION } from "../../persistence/ProjectionBaselineRows.ts";
import { PROJECTION_BASELINE_TABLES } from "../../persistence/ProjectionBaselineSchema.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { ProjectionBaselineRepository } from "../../persistence/Services/ProjectionBaselines.ts";
import { OrchestrationProjectionPipeline } from "../Services/ProjectionPipeline.ts";
import { goldenEvents, UNPROJECTED_EVENT_TYPES } from "./ProjectionPipeline.golden.fixture.ts";
import { makeProjectionPipelinePrefixedTestLayer } from "./ProjectionPipeline.test.helpers.ts";

/**
 * If this digest changes, the same events now project to different rows. Live databases keep the
 * rows the old rules wrote, so raise PROJECTION_REPLAY_VERSION together with the values below.
 * Only a purely additive column whose migration default equals what replay writes needs no raise.
 */
const GOLDEN = {
  replayVersion: 2,
  digest: "4c345bc040a266d912fc6fe3824b43135f0da73ad0cc6caa11be74434223181b",
};

/** Tables the golden log leaves empty; every other baseline table must have rows. */
const EMPTY_BY_DESIGN = new Set([
  "projection_usage_codex_state",
  "projection_usage_codex_retired_turns",
]);

it.layer(Layer.fresh(makeProjectionPipelinePrefixedTestLayer("bigbud-projection-golden-")))(
  "projection rules",
  (it) => {
    it.effect("project the golden event log to the recorded rows", () =>
      Effect.gen(function* () {
        const eventStore = yield* OrchestrationEventStore;
        const pipeline = yield* OrchestrationProjectionPipeline;
        const sql = yield* SqlClient.SqlClient;
        const events = goldenEvents();

        const covered = new Set<string>([
          ...events.map((event) => event.type),
          ...UNPROJECTED_EVENT_TYPES,
        ]);
        const known = OrchestrationEvent.members.map((member) => member.fields.type.literal);
        assert.deepEqual(
          known.filter((type) => !covered.has(type)),
          [],
          "add new event types to the golden log",
        );

        for (const { sequence: _sequence, ...event } of events) {
          yield* pipeline.projectEvent(yield* eventStore.append(event));
        }
        for (const table of PROJECTION_BASELINE_TABLES) {
          if (EMPTY_BY_DESIGN.has(table)) continue;
          const rows = yield* sql.unsafe<{ readonly count: number }>(
            `SELECT COUNT(*) AS count FROM ${table}`,
          );
          assert.isAbove(rows[0]!.count, 0, `${table} is not covered by the golden log`);
        }
        const digest = yield* (yield* ProjectionBaselineRepository).captureDigest();
        assert.deepEqual({ replayVersion: PROJECTION_REPLAY_VERSION, digest }, GOLDEN);
      }),
    );
  },
);
