import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { readOrganizationRawFacts } from "../../thread-organization/organizationFacts.query.ts";
import { makeTerminalActivity } from "./TerminalActivity.ts";

const layer = it.layer(SqlitePersistenceMemory);
const status = (
  revision: string,
  state: "working" | "needs-approval" | "needs-input",
  generation = "g1",
) => ({
  runtimeGeneration: generation,
  revision,
  state,
});

const insertThread = (threadId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT OR IGNORE INTO projection_threads (
        thread_id, project_id, title, purpose, model_selection_json, runtime_mode,
        interaction_mode, created_at, updated_at, archived_at, deleted_at
      ) VALUES (${threadId}, 'p', 't', 'standard', '{"provider":"codex","model":"m"}',
        'full-access', 'default', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL, NULL)`;
    return () =>
      readOrganizationRawFacts(sql, threadId).pipe(
        Effect.map((rows) => ({
          actionable: rows[0]!.actionable,
          ids: JSON.parse(rows[0]!.attentionIdsJson) as string[],
        })),
      );
  });

layer("terminal agent approval attention", (it) => {
  it.effect("raises organiser attention while an approval is displayed and clears it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const facts = yield* insertThread("ta-approval");
        const activity = yield* makeTerminalActivity();
        yield* activity.agentStatus("ta-approval", "pane", status("1", "working"));
        assert.equal((yield* facts()).actionable, 0);

        yield* activity.agentStatus("ta-approval", "pane", status("2", "needs-approval"));
        const raised = yield* facts();
        assert.equal(raised.actionable, 1);
        assert.match(raised.ids[0] ?? "", /^terminal-approval:pane:/);

        yield* activity.agentStatus("ta-approval", "pane", status("3", "working"));
        assert.equal((yield* facts()).actionable, 0);

        yield* activity.agentStatus("ta-approval", "pane", status("4", "needs-approval"));
        yield* activity.agentStatus("ta-approval", "pane", null);
        assert.equal((yield* facts()).actionable, 0);
      }),
    ),
  );

  it.effect("keeps attention until the last pane resolves its question or approval", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const id = "ta-questions";
        const facts = yield* insertThread(id);
        const activity = yield* makeTerminalActivity();
        yield* activity.agentStatus(id, "first", status("1", "needs-input"));
        yield* activity.agentStatus(id, "second", status("1", "needs-approval"));
        assert.equal((yield* facts()).ids.length, 2);
        yield* activity.agentStatus(id, "second", null);
        assert.equal((yield* facts()).actionable, 1);
        yield* activity.agentStatus(id, "first", status("2", "working"));
        assert.equal((yield* facts()).actionable, 0);
      }),
    ),
  );

  it.effect("drops live approval attention at startup", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const facts = yield* insertThread("ta-restart");
        const activity = yield* makeTerminalActivity();
        yield* activity.agentStatus("ta-restart", "pane", status("1", "needs-approval"));
        assert.equal((yield* facts()).actionable, 1);
        yield* makeTerminalActivity();
        assert.equal((yield* facts()).actionable, 0);
      }),
    ),
  );
});
