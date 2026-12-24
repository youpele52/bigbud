import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Client from "effect/sql/SqlClient";
import type { Connection } from "effect/sql/SqlConnection";
import * as Statement from "effect/sql/Statement";

interface SqliteClientOptions {
  readonly spanAttributes?: Record<string, unknown> | undefined;
  readonly transformResultNames?: ((str: string) => string) | undefined;
  readonly transformQueryNames?: ((str: string) => string) | undefined;
}

/** Shared transaction ownership and statement compilation for both worker runtimes. */
export const makeSqliteClient = Effect.fn("makeSqliteClient")(function* (
  options: SqliteClientOptions,
  acquireConnection: Effect.Effect<Connection, never, Scope.Scope>,
): Effect.fn.Return<Client.SqlClient, never, Scope.Scope | Reactivity.Reactivity> {
  const compiler = Statement.makeCompilerSqlite(options.transformQueryNames);
  const transformRows = options.transformResultNames
    ? Statement.defaultTransforms(options.transformResultNames).array
    : undefined;

  const connection = yield* acquireConnection;
  // Effect 4.2's shared SQLite leasing: one permit per statement or transaction, and a
  // failed COMMIT cleanup poisons the connection until a ROLLBACK succeeds.
  const { acquirer, borrower, transactionAcquirer, onCommitFailure, isTransaction } =
    Client.makeSqliteAcquirers({
      connection: Effect.succeed(connection),
      semaphore: yield* Semaphore.make(1),
    });

  return yield* Client.make({
    driver: "sqlite-node",
    acquirer,
    borrower,
    compiler,
    transactionAcquirer,
    onCommitFailure,
    isTransaction,
    spanAttributes: [
      ...(options.spanAttributes ? Object.entries(options.spanAttributes) : []),
      ["db.system.name", "sqlite"],
    ],
    transformRows,
  });
});
