import * as Context from "effect/Context";
import type * as SqlClient from "effect/sql/SqlClient";

/** Independent read-only connection: usage scans must not hold the operational SQL queue. */
export const UsageSqlClient = Context.Service<SqlClient.SqlClient>(
  "bigbud/persistence/UsageSqlClient",
);
