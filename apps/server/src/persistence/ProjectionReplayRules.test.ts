import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PROJECTION_REPLAY_VERSION } from "./ProjectionBaselineRows.ts";
import {
  callsProjectionWrite,
  changedRuleFiles,
  fingerprint,
  mentionsBaselineTable,
  migrationSource,
  productionSources,
  readSource,
  replayRuleFiles,
  writesBaselineTable,
} from "./ProjectionReplayRules.test.helpers.ts";

const FINGERPRINT_FILE = join(import.meta.dirname, "ProjectionReplayRules.fingerprint.json");
const RECORD = process.env.BIGBUD_RECORD_REPLAY_RULES;

/** Migrations after 216 that mention a baseline table: migration id -> why a replay still matches. */
const REVIEWED_MIGRATIONS: Readonly<Record<number, string>> = {};

/** Files besides the projectors' repositories that write baseline tables, and why that is safe. */
const REVIEWED_WRITERS: Readonly<Record<string, string>> = {
  "deletion/Layers/EntityPurge.sql.ts":
    "Not used in production. Decide how a baseline handles it before wiring it in.",
  "deletion/Layers/ProjectDeletion.sql.ts":
    "Leftover threads of a deleted project: alignLiveOnlyProjections removes them.",
  "deletion/Layers/SoftDeletedThreadPurge.ts":
    "Soft-deleted threads: alignLiveOnlyProjections removes them.",
  "orchestration/Layers/ProjectionPipeline.baseline.liveOnly.ts": "Verification workspace only.",
  "orchestration/Layers/ProjectionPipeline.baseline.workspace.ts":
    "Verification workspace only, and it upserts the projector cursors, not a baseline table.",
  "orchestration/Layers/ProjectionPipeline.ts":
    "Upserts the projector cursors, not a baseline table.",
  "orchestration/Layers/ProjectionPipeline.usageBackfill.ts": "Baselines wait for this backfill.",
  "orchestration/Layers/ProjectionPipeline.usageEstimateBackfill.ts":
    "Baselines wait for this backfill.",
  "orchestration/ProjectWorkspace.museArchive.ts":
    "The same transaction normally writes a thread.session-set that recreates the row.",
  "persistence/Layers/ProjectionBaselines.restoreRows.ts": "Restores a verified baseline.",
  "persistence/Layers/ProjectionCheckpoints.ts": "Turn checkpoints, written by the projectors.",
  "provider/Layers/ProviderSessionDirectory.ts": "Another table (provider_session_runtime).",
  "terminal/activity/terminalActivity.sql.ts":
    "latest_terminal_activity_at is in PROJECTION_THREADS_LIVE_ONLY_COLUMNS.",
  "ws/wsRpcHandlers.kanban.ts": "Another table (projection_kanban).",
  "ws/wsRpcHandlers.notes.ts": "Another table (projection_notes).",
};

describe("projection replay rules", () => {
  it("records a decision whenever code that decides stored rows changes", () => {
    const current = Object.fromEntries(
      replayRuleFiles().map((path) => [path, fingerprint(readSource(path))]),
    );
    if (RECORD) {
      const contents = {
        replayVersion: PROJECTION_REPLAY_VERSION,
        decision: RECORD,
        files: current,
      };
      writeFileSync(FINGERPRINT_FILE, `${JSON.stringify(contents, null, 2)}\n`);
    }
    const recorded = JSON.parse(readFileSync(FINGERPRINT_FILE, "utf8")) as {
      readonly replayVersion: number;
      readonly files: Readonly<Record<string, string>>;
    };
    expect(
      {
        replayVersion: PROJECTION_REPLAY_VERSION,
        changed: changedRuleFiles(recorded.files, current),
      },
      "These files decide which rows events project to. If the same events now give different " +
        "rows, raise PROJECTION_REPLAY_VERSION. Then record the decision with " +
        'BIGBUD_RECORD_REPLAY_RULES="<why stored rows do or do not change>" on this test.',
    ).toEqual({ replayVersion: recorded.replayVersion, changed: [] });
  });

  it("covers the rule helpers that are easy to miss", () => {
    expect(replayRuleFiles()).toEqual(
      expect.arrayContaining([
        "orchestration/Layers/ProjectionPipeline.projector.threadTurns.ts",
        "orchestration/PendingTurnStart.logic.ts",
        "orchestration/usageObservable.ts",
        "persistence/Layers/ProjectionThreads.organization.ts",
        "persistence/Layers/ProjectionTurns.failedStart.ts",
        "persistence/Layers/ProjectionUsageCodex.reducer.ts",
      ]),
    );
    expect(changedRuleFiles({ a: "1", b: "1" }, { a: "2", c: "1" })).toEqual(["a", "b", "c"]);
  });

  it("reviews every later migration that mentions a baseline table", () => {
    const unreviewed = productionSources().filter((path) => {
      const id = Number(/^persistence\/Migrations\/(\d+)_/.exec(path)?.[1] ?? 0);
      return id > 216 && !REVIEWED_MIGRATIONS[id] && mentionsBaselineTable(migrationSource(path));
    });
    expect(
      unreviewed,
      "Stored baselines do not get this change. Raise PROJECTION_REPLAY_VERSION, or list the " +
        "column in PROJECTION_THREADS_LIVE_ONLY_COLUMNS, or explain here why neither applies.",
    ).toEqual([]);
    expect(mentionsBaselineTable("ALTER TABLE projection_turns ADD COLUMN x TEXT")).toBe(true);
    expect(mentionsBaselineTable("ALTER TABLE projection_thread_watches ADD x")).toBe(false);
    // These rebuilt baseline tables through a loop or a shared helper.
    for (const name of ["081_ProjectionThreadOwnership", "083_ProjectionThreadStateOwnership"]) {
      expect(mentionsBaselineTable(migrationSource(`persistence/Migrations/${name}.ts`))).toBe(
        true,
      );
    }
  });

  it("reviews every writer outside the projectors", () => {
    const ruleFiles = new Set(replayRuleFiles());
    const writers = productionSources().filter(
      (path) =>
        !path.startsWith("persistence/Migrations") &&
        // Listed writers stay listed even when a projector file also imports them.
        (!ruleFiles.has(path) || Object.hasOwn(REVIEWED_WRITERS, path)) &&
        (writesBaselineTable(readSource(path)) || callsProjectionWrite(readSource(path))),
    );
    expect(
      writers,
      "A replay does not run this code, so its writes make every later baseline fail. Write " +
        "through an event, or make verification ignore it and explain that in REVIEWED_WRITERS.",
    ).toEqual(Object.keys(REVIEWED_WRITERS).toSorted());
    expect(writesBaselineTable("DELETE FROM projection_turns WHERE 1")).toBe(true);
    expect(callsProjectionWrite("projectionThreads.deleteById({ threadId })")).toBe(true);
    const service = "const repository = yield* ProjectionTurnRepository;";
    expect(callsProjectionWrite(`${service} repository\n  .upsert(row)`)).toBe(true);
    expect(callsProjectionWrite("yield* ProjectionNoteRepository; notes.upsert(row)")).toBe(false);
  });
});
