import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/** Metadata writes run in one SQL transaction; an enclosing transaction is reused as a savepoint.
 * Effect 4.2 reserves the connection inside `restore`, so an outer deadline can cancel the queue
 * wait without detaching an acquisition fiber, and nested `sql.withTransaction` calls share the
 * client's transaction services (a separate `makeWithTransaction` would not).
 */
export const withMetadataTransaction = Effect.fn("withMetadataTransaction")(function* <A, E, R>(
  sql: SqlClient.SqlClient,
  effect: Effect.Effect<A, E, R>,
) {
  return yield* sql.withTransaction(effect);
});
