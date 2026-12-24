import { Effect, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas";
import { ProjectionTurnRepositoryLive } from "../../../persistence/Layers/ProjectionTurns.ts";
import { ProjectionTurnRepository } from "../../../persistence/Services/ProjectionTurns.ts";

/**
 * Reads the persisted turn, so a restart never re-announces a finished provider turn.
 * `undefined` where the composition has no database (isolated harnesses).
 */
export const makeV2ProviderTurnLookup = Effect.fn("makeV2ProviderTurnLookup")(function* () {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) return undefined;
  const turns = yield* ProjectionTurnRepository.pipe(
    Effect.provide(ProjectionTurnRepositoryLive),
    Effect.provideService(SqlClient.SqlClient, sql.value),
  );
  return async (threadId: ThreadId, turnId: TurnId) => {
    const row = await Effect.runPromise(turns.getByTurnId({ threadId, turnId }));
    return (
      Option.isSome(row) &&
      row.value.completedAt !== null &&
      row.value.state !== "pending" &&
      row.value.state !== "running"
    );
  };
});
