import { PEER_GRANT_OWNER_PATH } from "@bigbud/contracts/constants/remotePeer.constant.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SqlClient from "effect/sql/SqlClient";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WORKER_AUTHORITY } from "../peer-orchestration/peerFixtures.test.helpers.ts";
import { ServerConfig } from "../startup/config.ts";
import { peerGrantOwnerRoute } from "./peerGrantOwnerRoute.ts";
import { makePeerRouteFixture, makePoster, WORKSPACE } from "./peerRoutes.test.helpers.ts";

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

async function ownerRoute() {
  const fixture = await makePeerRouteFixture();
  const config = Layer.effect(
    ServerConfig,
    Effect.gen(function* () {
      const base = yield* ServerConfig;
      return { ...base, mode: "remote" as const };
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest("/tmp/peer-owner", "/tmp/peer-owner").pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  );
  const app = HttpRouter.toWebHandler(
    peerGrantOwnerRoute.pipe(HttpRouter.provideRequest(Layer.mergeAll(fixture.services, config))),
    { disableLogger: true },
  );
  cleanup.push(fixture.dispose, () => app.dispose());
  return { fixture, post: makePoster(app) };
}

const issue = (overrides: Record<string, unknown> = {}) => ({
  action: "issue",
  authorityId: WORKER_AUTHORITY,
  coordinatorAuthorityId: "a".repeat(32),
  coordinatorKeyFingerprint: `sha256:${"b".repeat(64)}`,
  actions: ["delegate", "status", "follow", "cancel"],
  ceiling: { runtimeMode: "approval-required", providers: ["codex"], workspaceRoots: [WORKSPACE] },
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  ...overrides,
});

describe("owner peer grant administration", () => {
  it("issues, supersedes, lists and revokes grants for workspaces this worker has", async () => {
    const { post } = await ownerRoute();
    const first = await post(PEER_GRANT_OWNER_PATH, issue());
    expect(first.status).toBe(200);
    const grant = first.json.grants[0];
    expect(grant.workerAuthorityId).toBe(WORKER_AUTHORITY);
    expect(grant.revokedAt).toBeNull();
    // Re-pairing the same coordinator revokes the previous grant atomically.
    const second = await post(PEER_GRANT_OWNER_PATH, issue());
    expect(second.status).toBe(200);
    const listed = await post(PEER_GRANT_OWNER_PATH, {
      action: "list",
      authorityId: WORKER_AUTHORITY,
    });
    expect(listed.json.grants).toHaveLength(2);
    expect(
      listed.json.grants.filter((entry: { revokedAt: string | null }) => entry.revokedAt === null),
    ).toHaveLength(1);
    const revoked = await post(PEER_GRANT_OWNER_PATH, {
      action: "revoke",
      authorityId: WORKER_AUTHORITY,
      grantId: second.json.grants[0].grantId,
    });
    expect(revoked.json.grants[0].revokedAt).not.toBeNull();
  });

  it("refuses unknown workspaces, other authorities, bad expiry and unknown grants", async () => {
    const { post } = await ownerRoute();
    const refused = async (body: unknown) => (await post(PEER_GRANT_OWNER_PATH, body)).json.refused;
    expect(
      await refused(
        issue({
          ceiling: {
            runtimeMode: "approval-required",
            providers: ["codex"],
            workspaceRoots: ["/srv/not-a-project"],
          },
        }),
      ),
    ).toBe("exceeds-ceiling");
    expect(await refused(issue({ authorityId: "f".repeat(32) }))).toBe("authority-mismatch");
    expect(await refused(issue({ expiresAt: "2020-01-01T00:00:00.000Z" }))).toBe("invalid-request");
    expect(
      await refused(issue({ expiresAt: new Date(Date.now() + 400 * 86_400_000).toISOString() })),
    ).toBe("invalid-request");
    expect(await refused({ ...issue(), extra: 1 })).toBe("invalid-request");
    expect(
      await refused({
        action: "revoke",
        authorityId: WORKER_AUTHORITY,
        grantId: "00000009-0000-4000-8000-000000000009",
      }),
    ).toBe("unknown-grant");
  });
});

const review = (overrides: Record<string, unknown> = {}) =>
  issue({
    action: "issue-review",
    reviewProjectId: "peer-project",
    actions: ["delegate", "status", "cancel"],
    ...overrides,
  });

describe("owner-only fresh read-only review grants", () => {
  it("supersedes a metadata grant with a distinct ID and does not upgrade the old enrollment", async () => {
    const { fixture, post } = await ownerRoute();
    const sql = await fixture.system.runSql(SqlClient.SqlClient);
    const old = (await post(PEER_GRANT_OWNER_PATH, issue())).json.grants[0];
    await Effect.runPromise(
      sql`INSERT INTO peer_inspection_enrollments(grant_id,project_id) VALUES(${old.grantId},'peer-project')`,
    );
    const result = await post(PEER_GRANT_OWNER_PATH, review());
    expect(result.status).toBe(200);
    const grant = result.json.grants[0];
    expect(grant.grantId).not.toBe(old.grantId);
    expect(grant.actions).toEqual(["delegate", "status", "cancel"]);
    expect(
      await Effect.runPromise(
        sql`SELECT grant_id,project_id,purpose FROM peer_inspection_enrollments ORDER BY purpose`,
      ),
    ).toEqual([
      { grant_id: old.grantId, project_id: "peer-project", purpose: "metadata" },
      { grant_id: grant.grantId, project_id: "peer-project", purpose: "review" },
    ]);
    expect(
      (await Effect.runPromise(fixture.repositories.grants.get(old.grantId)))?.revokedAt,
    ).not.toBeNull();
    expect((await post(PEER_GRANT_OWNER_PATH, review({ grantId: old.grantId }))).status).toBe(400);
    expect(
      (await post(PEER_GRANT_OWNER_PATH, issue({ reviewProjectId: "peer-project" }))).status,
    ).toBe(400);
    expect((await post(PEER_GRANT_OWNER_PATH, review({ reviewProjectId: "foreign" }))).status).toBe(
      403,
    );
    expect(
      (await post(PEER_GRANT_OWNER_PATH, review({ coordinatorAuthorityId: WORKER_AUTHORITY })))
        .status,
    ).toBe(403);
    expect(
      (
        await post(
          PEER_GRANT_OWNER_PATH,
          review({ actions: ["delegate", "status", "follow", "cancel"] }),
        )
      ).status,
    ).toBe(400);
    expect(await Effect.runPromise(fixture.repositories.grants.list(10))).toHaveLength(2);
  });
  it("fails closed on rollback, stale project configuration and a failed enrollment insert", async () => {
    const { fixture, post } = await ownerRoute();
    const sql = await fixture.system.runSql(SqlClient.SqlClient);
    const old = (await post(PEER_GRANT_OWNER_PATH, issue())).json.grants[0];
    vi.stubEnv("BIGBUD_DISABLE_WORKSPACE_ACCESS", "1");
    try {
      expect((await post(PEER_GRANT_OWNER_PATH, review())).status).toBe(503);
    } finally {
      vi.unstubAllEnvs();
    }
    await Effect.runPromise(
      sql`CREATE TRIGGER reject_review BEFORE INSERT ON peer_inspection_enrollments BEGIN SELECT RAISE(FAIL,'no enrollment'); END`,
    );
    expect((await post(PEER_GRANT_OWNER_PATH, review())).status).toBe(503);
    await Effect.runPromise(sql`DROP TRIGGER reject_review`);
    await Effect.runPromise(
      sql`UPDATE projection_projects SET workspace_execution_target_id='ssh:host=fixture' WHERE project_id='peer-project'`,
    );
    expect((await post(PEER_GRANT_OWNER_PATH, review())).status).toBe(403);
    await Effect.runPromise(
      sql`UPDATE projection_projects SET workspace_execution_target_id='local',default_model_selection_json='{"provider":"codex","model":"changed"}' WHERE project_id='peer-project'`,
    );
    expect((await post(PEER_GRANT_OWNER_PATH, review())).status).toBe(403);
    await Effect.runPromise(
      sql`UPDATE projection_projects SET default_model_selection_json='{"provider":"claudeAgent","model":"wrong"}' WHERE project_id='peer-project'`,
    );
    expect((await post(PEER_GRANT_OWNER_PATH, review())).status).toBe(403);
    expect(await Effect.runPromise(fixture.repositories.grants.list(10))).toEqual([old]);
    expect(await Effect.runPromise(sql`SELECT 1 FROM peer_inspection_enrollments`)).toHaveLength(0);
  });
});
