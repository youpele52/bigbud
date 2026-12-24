import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ProjectionCatalogQuery } from "../Services/ProjectionCatalogQuery.ts";
import { ProjectionCatalogQueryLive } from "./ProjectionCatalogQuery.ts";

const pick = (thread: { readonly id: string; readonly parentThread?: unknown }) => ({
  id: thread.id,
  ...("parentThread" in thread ? { parentThread: thread.parentThread } : {}),
  ...("accessFollowsParent" in thread
    ? { accessFollowsParent: (thread as { accessFollowsParent?: boolean }).accessFollowsParent }
    : {}),
});

const layer = it.layer(
  ProjectionCatalogQueryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
);
const projectId = ProjectId.make("project-family");

layer("ProjectionCatalogQuery parent access", (it) => {
  it.effect("carries a child's parent link and follow flag; a root thread has neither", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const query = yield* ProjectionCatalogQuery;
      yield* sql`DELETE FROM projection_threads`;
      yield* sql`DELETE FROM projection_projects`;
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at,
          last_used_at, deleting_at, deleted_at
        ) VALUES (
          'project-family', 'Family', '/family', '[]', '2026-08-01',
          '2026-08-01', '2026-08-01', NULL, NULL
        )
      `;
      yield* sql`
        INSERT INTO projection_threads (
          thread_id, project_id, title, purpose, model_selection_json, runtime_mode,
          interaction_mode, created_at, updated_at, archived_at, deleting_at, deleted_at,
          parent_thread_id, parent_thread_title, parent_thread_project_id, access_follows_parent
        ) VALUES
          ('root', 'project-family', 'Root', 'standard',
           '{"provider":"codex","model":"gpt-5"}', 'full-access', 'default',
           '2026-08-01', '2026-08-03', NULL, NULL, NULL, NULL, NULL, NULL, 1),
          ('following', 'project-family', 'Following', 'standard',
           '{"provider":"codex","model":"gpt-5"}', 'full-access', 'default',
           '2026-08-01', '2026-08-02', NULL, NULL, NULL, 'root', 'Root', NULL, 1),
          ('unlinked', 'project-family', 'Unlinked', 'standard',
           '{"provider":"codex","model":"gpt-5"}', 'approval-required', 'default',
           '2026-08-01', '2026-08-01', NULL, NULL, NULL, 'root', 'Root', 'project-family', 0)
      `;

      const page = yield* query.getProjectThreadSummaries({ projectId, limit: 20 });
      const sidebar = yield* query.getSidebarThreadCatalog();
      const expected = {
        root: {},
        following: {
          parentThread: { threadId: "root", title: "Root", projectId: "project-family" },
          accessFollowsParent: true,
        },
        unlinked: {
          parentThread: { threadId: "root", title: "Root", projectId: "project-family" },
          accessFollowsParent: false,
        },
      } as const;
      assert.deepEqual(
        page.threads.map(pick),
        (["root", "following", "unlinked"] as const).map((id) =>
          Object.assign({ id }, expected[id]),
        ),
      );
      // The sidebar shares the summary columns: whatever it lists carries the same fields.
      for (const thread of sidebar.threads) {
        assert.deepEqual(pick(thread), {
          id: thread.id,
          ...expected[thread.id as keyof typeof expected],
        });
      }
    }),
  );
});
