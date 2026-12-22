import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import { migrateMaintenance } from "../maintenance/maintenance.fixture.ts";
import { createDispatcher, type DeliveryOutcome } from "./dispatcher.ts";
import { workerEnvironment } from "./native.ts";
import { deliveryStore } from "./store.ts";

/** Claims the first job, as the native scheduler does for a due one. */
const schedule = async (input: Record<string, unknown>) => {
  const { batch } = input.command as {
    batch: {
      owner_generation: number;
      now_ms: number;
      jobs: { job_id: string; attempt: number }[];
    };
  };
  const [job] = batch.jobs;
  return {
    output: {
      result: "scheduled",
      decisions: [
        {
          kind: "claim",
          job_id: job?.job_id,
          attempt: (job?.attempt ?? 0) + 1,
          lease: {
            owner_generation: batch.owner_generation,
            token: "lease",
            expires_at_ms: batch.now_ms + 600_000,
          },
        },
      ],
    },
  };
};

it.effect("looks again soon while an installer runs, without using up attempts", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateMaintenance;
    let now = 1_000;
    const dispatcher = createDispatcher(sql, "test", schedule, () => now);
    yield* deliveryStore(sql, "test").enqueue("long", "operation", "{}", now);
    yield* deliveryStore(sql, "test").enqueue("other", "update", "{}", now + 1);
    const ran: string[] = [];
    const handler = (outcome: DeliveryOutcome) => async (job: { id: string }) => {
      ran.push(job.id);
      return outcome;
    };
    const handlers = { operation: handler("polling"), update: handler("deferred") };
    yield* Effect.promise(() => dispatcher.pump(handlers));
    now += 2;
    yield* Effect.promise(() => dispatcher.pump(handlers));
    now += 5_000;
    yield* Effect.promise(() => dispatcher.pump(handlers));
    assert.deepEqual(ran, ["long", "other", "long"]);
    const rows = yield* sql<{ id: string; attempt: number; due: number }>`
      SELECT id,attempt,due FROM delivery_jobs ORDER BY id`;
    assert.deepEqual(
      rows.map(({ attempt }) => attempt),
      [0, 0],
    );
    assert.equal(rows[0]?.due, now + 5_000);
  }).pipe(Effect.provide(layerMemory())),
);

it("passes installers the user's network settings and nothing of bigbud's", () => {
  const environment = workerEnvironment({
    PATH: "/bin",
    HTTPS_PROXY: "http://proxy",
    LC_ALL: "C",
    BIGBUD_TOKEN: "secret",
    PI_SELF_UPDATE_COMMAND: "curl",
    MUSE_CHANNEL: "beta",
  });
  assert.deepEqual(environment, { PATH: "/bin", HTTPS_PROXY: "http://proxy", LC_ALL: "C" });
});
