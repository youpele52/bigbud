/**
 * MANUAL gate, skipped unless `BIGBUD_BASELINE_COPY_DB` names a COPY of a real database (never
 * the live file). It migrates the copy, runs the startup backfills, asks for a verified baseline
 * at the frontier, then projects one more event and asks again, printing durations and any
 * mismatch report (table and column names with counts, never cell values):
 *
 *   BIGBUD_BASELINE_COPY_DB=/tmp/copy/state.sqlite \
 *     bun run --cwd apps/server vitest run src/orchestration/Layers/ProjectionPipeline.baseline.copyHarness.test.ts
 *
 * Make the copy with SQLite's `VACUUM INTO`. It holds private conversations: delete it afterwards.
 */
import { dirname, join } from "node:path";

import { CommandId, EventId, ProjectId } from "@bigbud/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Effect, Exit, Layer, Logger, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect } from "vitest";

import { refuseLiveDatabase } from "../../persistence/Layers/EventLogMaintenance.copyHarness.guard.ts";
import { OrchestrationEventStoreLive } from "../../persistence/Layers/OrchestrationEventStore.ts";
import { makeSqlitePersistenceLive } from "../../persistence/Layers/Sqlite.ts";
import { orchestrationSequenceFrontierSql } from "../../persistence/OrchestrationSequenceFrontier.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { ProjectionBaselineRepository } from "../../persistence/Services/ProjectionBaselines.ts";
import { ServerConfig } from "../../startup/config.ts";
import { OrchestrationProjectionPipeline } from "../Services/ProjectionPipeline.ts";
import { OrchestrationProjectionPipelineLive } from "./ProjectionPipeline.ts";

const DB = process.env.BIGBUD_BASELINE_COPY_DB;
// Fail at import, before any layer can open (and migrate) the file.
const refused = DB ? refuseLiveDatabase(DB) : null;
if (refused !== null) {
  throw new Error(`BIGBUD_BASELINE_COPY_DB must name a copy, not a live database: ${refused}`);
}
/** `mismatch`: the run is expected to end in a reported mismatch (before a fix). */
const EXPECT = process.env.BIGBUD_BASELINE_COPY_EXPECT ?? "verified";

const log = (line: string) => process.stderr.write(`[baseline copy] ${line}\n`);
const seconds = (since: number) => ((performance.now() - since) / 1000).toFixed(1);

let mismatchReports = 0;
const stderrLogger = Logger.make<unknown, void>(({ logLevel, message }) => {
  if (logLevel !== "Warn" && logLevel !== "Error" && logLevel !== "Fatal") return;
  const parts = Array.isArray(message) ? message : [message];
  if (parts[0] === "projection baseline replay mismatch") mismatchReports += 1;
  log(`${logLevel}: ${parts.map((part) => JSON.stringify(part)).join(" ")}`);
});

const frontier = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly sequence: number }>`
    SELECT ${orchestrationSequenceFrontierSql(sql)} AS sequence`;
  return rows[0]?.sequence ?? 0;
});

const verifyFrontier = Effect.fn("verifyFrontier")(function* (label: string) {
  const pipeline = yield* OrchestrationProjectionPipeline;
  const baselines = yield* ProjectionBaselineRepository;
  const before = Option.getOrUndefined(yield* baselines.latestVerified());
  const target = yield* frontier;
  log(`${label}: source baseline at ${before?.sequence ?? "none"}, frontier ${target}`);
  const started = performance.now();
  const exit = yield* Effect.exit(pipeline.ensureVerifiedBaselineThroughWithoutCompaction!(target));
  const after = Option.getOrUndefined(yield* baselines.latestVerified());
  const outcome = Exit.isSuccess(exit)
    ? `verified at ${after?.sequence} (${after?.verificationDetail ?? "by replay"})`
    : mismatchReports > 0
      ? "REPLAY MISMATCH"
      : "NO VERIFIED BASELINE and no mismatch: no candidate could be created, or it failed";
  log(`${label}: ${outcome} in ${seconds(started)} s`);
  return { verified: Exit.isSuccess(exit), detail: after?.verificationDetail ?? null };
});

const projectOneMoreEvent = Effect.gen(function* () {
  const eventStore = yield* OrchestrationEventStore;
  const pipeline = yield* OrchestrationProjectionPipeline;
  const now = new Date().toISOString();
  const projectId = ProjectId.make(`copy-harness-${now}`);
  const event = yield* eventStore.append({
    type: "project.created",
    eventId: EventId.make(`copy-harness-event-${now}`),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: now,
    commandId: CommandId.make(`copy-harness-command-${now}`),
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload: {
      projectId,
      title: "Copy harness",
      workspaceRoot: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: now,
      updatedAt: now,
    },
  });
  yield* pipeline.projectEvent(event);
});

// `it.live`: verification pauses between replay pages, which a test clock would never resume.
it.live.skipIf(!DB)(
  "verifies the projections of a copied database",
  () =>
    Effect.gen(function* () {
      const started = performance.now();
      yield* Effect.gen(function* () {
        const pipeline = yield* OrchestrationProjectionPipeline;
        log(`migrated in ${seconds(started)} s`);
        yield* pipeline.bootstrap;
        const backfillStarted = performance.now();
        yield* pipeline.backfillUsageContributions;
        log(`startup backfills finished in ${seconds(backfillStarted)} s`);
        const first = yield* verifyFrontier("first run");
        if (EXPECT === "mismatch") {
          expect(first.verified).toBe(false);
          expect(mismatchReports).toBeGreaterThan(0);
          return;
        }
        expect(first.verified).toBe(true);
        yield* projectOneMoreEvent;
        const second = yield* verifyFrontier("second run");
        expect(second).toEqual({ verified: true, detail: null });
      }).pipe(
        Effect.provide(
          OrchestrationProjectionPipelineLive.pipe(
            Layer.provideMerge(OrchestrationEventStoreLive),
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), join(dirname(DB!), "harness-state")),
            ),
            Layer.provideMerge(makeSqlitePersistenceLive(DB!)),
            Layer.provideMerge(NodeServices.layer),
            Layer.provideMerge(Logger.layer([stderrLogger])),
          ),
        ),
      );
    }),
  { timeout: 7_200_000 },
);
