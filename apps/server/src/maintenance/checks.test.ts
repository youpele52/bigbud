import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import delivery from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import retries from "../persistence/Migrations/197_MaintenanceSourceRetries.ts";
import { nativeWorker } from "../delivery/native.ts";
import { sourceChecks } from "./checks.ts";
import { maintenancePolicy } from "./policy.ts";
import { program } from "./inventory.ts";
import type { Owner } from "./owner.ts";

it.effect.skipIf(process.env.BIGBUD_MAINTENANCE_NATIVE_TEST !== "1")(
  "persists Rust backoff across restart, bounds attempts and isolates changed installations",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* delivery;
      yield* retries;
      yield* retries;
      const native = nativeWorker("bigbud-maintenance");
      try {
        const owner = { sql, request: native.request } as Owner;
        const row = { program: program("gh", "gh"), evidence: "a" };
        const state = maintenancePolicy(sql);
        const policy = (yield* state.read).policy;
        let now = new Date(2026, 11, 15, 2, 10).getTime();
        const restart = () => sourceChecks(owner, () => now);
        for (const delay of [60000, 300000]) {
          const due = yield* Effect.promise(() => restart().postpone(row, policy, true));
          assert.isAtLeast(due - now, delay);
          assert.isAtMost(due - now, delay + 15000);
          assert.equal((yield* Effect.promise(() => restart().pending(row)))?.due, due);
          now = due;
        }
        const exhausted = yield* Effect.promise(() => restart().postpone(row, policy, true));
        assert.isAbove(exhausted - now, 2 * 86400000);
        assert.isUndefined(
          yield* Effect.promise(() => restart().pending({ ...row, evidence: "b" })),
        );
        assert.equal((yield* state.read).items.size, 0);
        yield* Effect.promise(() => restart().clear(row));
        assert.isUndefined(yield* Effect.promise(() => restart().pending(row)));
      } finally {
        native.close();
      }
    }).pipe(Effect.provide(layerMemory())),
);
