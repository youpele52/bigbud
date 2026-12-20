import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts/constants/project.constant.ts";
import { PeerReviewGrantScope } from "@bigbud/contracts/server/remotePeer.wire.ts";
import { CodexModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import { destinationPath } from "../../workspace-access/WorkspaceDestination.paths.ts";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { PeerGrant } from "@bigbud/contracts/server/remotePeer.ts";

import { findPeerPermissionViolations } from "../../peer-orchestration/peerPermission.narrowing.ts";
import { toPersistenceDecodeCauseError, toPersistenceSqlError } from "../Errors.ts";
import {
  PeerGrantExceedsCeiling,
  PeerGrantRepository,
  type PeerGrantRepositoryShape,
} from "../Services/PeerGrants.ts";

interface Row {
  readonly grantId: string;
  readonly coordinatorAuthorityId: string;
  readonly coordinatorKeyFingerprint: string;
  readonly workerAuthorityId: string;
  readonly actionsJson: string;
  readonly ceilingJson: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

const columns = (sql: SqlClient.SqlClient) => sql`grant_id AS "grantId",
  coordinator_authority_id AS "coordinatorAuthorityId",
  coordinator_key_fingerprint AS "coordinatorKeyFingerprint",
  worker_authority_id AS "workerAuthorityId", actions_json AS "actionsJson",
  ceiling_json AS "ceilingJson", issued_at AS "issuedAt", expires_at AS "expiresAt",
  revoked_at AS "revokedAt"`;

const decodeGrant = Schema.decodeUnknownSync(PeerGrant);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const decode = (row: Row) =>
    Effect.try({
      try: () =>
        decodeGrant({
          grantId: row.grantId,
          coordinatorAuthorityId: row.coordinatorAuthorityId,
          coordinatorKeyFingerprint: row.coordinatorKeyFingerprint,
          workerAuthorityId: row.workerAuthorityId,
          actions: JSON.parse(row.actionsJson),
          ceiling: JSON.parse(row.ceilingJson),
          issuedAt: row.issuedAt,
          expiresAt: row.expiresAt,
          revokedAt: row.revokedAt,
        }),
      catch: toPersistenceDecodeCauseError("PeerGrantRepository.decode"),
    });
  const first = (rows: ReadonlyArray<Row>) => (rows[0] ? decode(rows[0]) : Effect.undefined);
  const sqlError = (operation: string) =>
    Effect.mapError(toPersistenceSqlError(`PeerGrantRepository.${operation}`));

  const get: PeerGrantRepositoryShape["get"] = (grantId) =>
    sql<Row>`SELECT ${columns(sql)} FROM peer_grants WHERE grant_id = ${grantId}`.pipe(
      sqlError("get"),
      Effect.flatMap(first),
    );

  const issue: PeerGrantRepositoryShape["issue"] = Effect.fn("PeerGrantRepository.issue")(
    function* ({ grant: input, localCeiling }) {
      const grant = yield* Effect.try({
        try: () => decodeGrant(input),
        catch: toPersistenceDecodeCauseError("PeerGrantRepository.issue"),
      });
      const violations = findPeerPermissionViolations(grant.ceiling, localCeiling);
      if (violations.length > 0)
        return yield* new PeerGrantExceedsCeiling({
          detail: `Grant exceeds the worker ceiling: ${violations.map((v) => v.kind).join(", ")}.`,
        });
      if (grant.revokedAt !== null)
        return yield* new PeerGrantExceedsCeiling({ detail: "A new grant must be unrevoked." });
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`UPDATE peer_grants SET revoked_at = ${grant.issuedAt}
              WHERE coordinator_authority_id = ${grant.coordinatorAuthorityId}
                AND revoked_at IS NULL AND grant_id <> ${grant.grantId}`;
            yield* sql`INSERT INTO peer_grants (grant_id, coordinator_authority_id,
                coordinator_key_fingerprint, worker_authority_id, actions_json, ceiling_json,
                issued_at, expires_at, revoked_at)
              VALUES (${grant.grantId}, ${grant.coordinatorAuthorityId},
                ${grant.coordinatorKeyFingerprint}, ${grant.workerAuthorityId},
                ${JSON.stringify(grant.actions)}, ${JSON.stringify(grant.ceiling)},
                ${grant.issuedAt}, ${grant.expiresAt}, NULL)`;
          }),
        )
        .pipe(sqlError("issue"));
      const stored = yield* get(grant.grantId);
      if (!stored)
        return yield* new PeerGrantExceedsCeiling({ detail: "The issued grant was not stored." });
      return stored;
    },
  );

  // The normal issue operation runs under this outer transaction: even its
  // supersession of an older grant rolls back if enrollment cannot be confirmed.
  const issueReview: PeerGrantRepositoryShape["issueReview"] = Effect.fn(
    "PeerGrantRepository.issueReview",
  )(
    function* ({
      grant,
      localCeiling,
      reviewProjectId,
      reviewFocus = "error-handling",
      reviewFile,
      projectCreatedAt,
      modelSelection,
    }) {
      const denied = new PeerGrantExceedsCeiling({
        detail:
          "A review requires one active worker-local Codex project and an exact review ceiling.",
      });
      const scope = {
        reviewFocus,
        ...(reviewFile !== undefined ? { reviewFile } : {}),
        reviewProjectId,
        actions: grant.actions,
        ceiling: grant.ceiling,
      };
      if (
        process.env.BIGBUD_DISABLE_WORKSPACE_ACCESS === "1" ||
        "grantId" in grant ||
        grant.workerAuthorityId === grant.coordinatorAuthorityId ||
        reviewProjectId === BUILT_IN_CHATS_PROJECT_ID ||
        !Schema.is(PeerReviewGrantScope)(scope) ||
        !(Date.parse(grant.expiresAt) > Date.now())
      )
        return yield* denied;
      const root = scope.ceiling.workspaceRoots[0];
      if (root === "/" || destinationPath(root, "linux") !== root) return yield* denied;
      // Repeat the owner's check in the same SQLite snapshot as issuance. A
      // stale engine projection or ambiguous root cannot authorize a different project.
      const rows = yield* sql<{
        id: string;
        created: string;
        model: string | null;
        execution: string;
        runtime: string;
        workspace: string;
      }>`
        SELECT project_id AS id, created_at AS created, default_model_selection_json AS model,
               execution_target_id AS execution, provider_runtime_execution_target_id AS runtime,
               workspace_execution_target_id AS workspace
        FROM projection_projects WHERE workspace_root=${root} AND deleted_at IS NULL AND deleting_at IS NULL LIMIT 2`;
      const project = rows[0];
      if (
        rows.length !== 1 ||
        !project ||
        project.id !== reviewProjectId ||
        project.created !== projectCreatedAt ||
        !project.model ||
        project.execution !== "local" ||
        project.runtime !== "local" ||
        project.workspace !== "local"
      )
        return yield* denied;
      const storedModel = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(CodexModelSelection),
      )(project.model, { onExcessProperty: "error" }).pipe(Effect.mapError(() => denied));
      if (!isDeepStrictEqual(storedModel, modelSelection)) return yield* denied;
      const issued = yield* issue({ grant: { ...grant, grantId: randomUUID() }, localCeiling });
      const inserted =
        yield* sql`INSERT INTO peer_inspection_enrollments(grant_id,project_id,purpose,review_focus,review_file)
        VALUES(${issued.grantId},${reviewProjectId},'review',${reviewFocus},${reviewFile ?? null}) RETURNING grant_id`;
      if (inserted.length !== 1) return yield* denied;
      return issued;
    },
    sql.withTransaction,
    Effect.catchTag("SqlError", (error) =>
      Effect.fail(toPersistenceSqlError("PeerGrantRepository.issueReview")(error)),
    ),
  );

  return {
    issue,
    issueReview,
    get,
    findActiveForCoordinator: (coordinatorAuthorityId) =>
      sql<Row>`SELECT ${columns(sql)} FROM peer_grants
        WHERE coordinator_authority_id = ${coordinatorAuthorityId} AND revoked_at IS NULL`.pipe(
        sqlError("findActiveForCoordinator"),
        Effect.flatMap(first),
      ),
    list: (limit) =>
      sql<Row>`SELECT ${columns(sql)} FROM peer_grants
        ORDER BY issued_at DESC, grant_id LIMIT ${Math.max(0, Math.min(limit, 256))}`.pipe(
        sqlError("list"),
        Effect.flatMap((rows) => Effect.forEach(rows, decode)),
      ),
    revoke: Effect.fn("PeerGrantRepository.revoke")(function* (grantId, revokedAt) {
      yield* sql`UPDATE peer_grants SET revoked_at = ${revokedAt}
        WHERE grant_id = ${grantId} AND revoked_at IS NULL`.pipe(sqlError("revoke"));
      return yield* get(grantId);
    }),
  } satisfies PeerGrantRepositoryShape;
});

export const PeerGrantRepositoryLive = Layer.effect(PeerGrantRepository, make);
