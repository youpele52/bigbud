import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { AutomationScheduleRepositoryLive } from "../../persistence/Layers/AutomationScheduleRepository.ts";
import { ProjectionTurnRepositoryLive } from "../../persistence/Layers/ProjectionTurns.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";

const baseLayer = Layer.mergeAll(NodeServices.layer, SqlitePersistenceMemory);

export const reconcileLayer = Layer.mergeAll(
  AutomationScheduleRepositoryLive,
  ProjectionTurnRepositoryLive,
).pipe(Layer.provideMerge(baseLayer));

export const clearAutomationTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM automation_runs`;
  yield* sql`DELETE FROM automation_schedules`;
  yield* sql`DELETE FROM projection_turns`;
});
