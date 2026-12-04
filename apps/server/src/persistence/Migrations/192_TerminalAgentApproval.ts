import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * Terminal agent approvals (terminal agent hooks plan, 1 December 2026).
 *
 * `terminal_agent_approval_attention` holds one row per pane whose structured agent hook
 * reported a displayed, unresolved approval. It is an organiser attention source like
 * `terminal_finished_attention`, but live-only: the terminal activity service empties it at
 * startup because hook observation does not survive a restart.
 *
 * Numbered after feat/ssh-rust-only migrations 188-191 when that branch was merged in.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS terminal_agent_approval_attention (
      thread_id TEXT NOT NULL,
      terminal_id TEXT NOT NULL,
      runtime_generation TEXT NOT NULL,
      raised_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, terminal_id)
    )
  `;
});
