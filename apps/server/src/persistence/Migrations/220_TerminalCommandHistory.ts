import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Commands typed in bigbud terminals, per execution target, for history suggestions. Only
 * eligible commands are stored (single line, at most 1,024 characters, no secrets).
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE terminal_command_history (
      id INTEGER PRIMARY KEY,
      scope TEXT NOT NULL,
      command TEXT NOT NULL,
      cwd TEXT,
      source TEXT NOT NULL CHECK (source IN ('shell-integration', 'screen')),
      use_count INTEGER NOT NULL,
      first_used_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL,
      UNIQUE (scope, command)
    )
  `;
  yield* sql`
    CREATE INDEX idx_terminal_command_history_recent
    ON terminal_command_history (scope, last_used_at DESC)
  `;
  // Overall retention prunes the oldest rows across every scope.
  yield* sql`
    CREATE INDEX idx_terminal_command_history_last_used
    ON terminal_command_history (last_used_at)
  `;
});
