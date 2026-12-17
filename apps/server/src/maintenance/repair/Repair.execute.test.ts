import { assert, it } from "@effect/vitest";
import {
  LOCAL_EXECUTION_TARGET_ID,
  MessageId,
  ThreadId,
  TurnId,
} from "@bigbud/contracts/core/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as NodeSqliteClient from "../../persistence/NodeSqliteClient.ts";
import Migration0195 from "../../persistence/Migrations/195_MaintenanceDelivery.ts";
import Migration0196 from "../../persistence/Migrations/196_Repair.ts";
import type { ProviderServiceShape } from "../../provider/Services/ProviderService.ts";
import type { ClaimedRepairJob, MaintenanceRepairCallbacks } from "./Repair.types.ts";
import {
  beginDecision,
  requireRepairing,
  reserveRepairAction,
  settleRepairAction,
} from "./Repair.persistence.ts";
import { actionId } from "./Repair.validation.ts";
import { runRepairAgent } from "./Repair.execute.ts";

it.effect(
  "runs a fake structured repair decision through host-brokered tools and verifies health",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* Migration0195;
      yield* Migration0196;
      const deadline = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const incidentId = "repair-unit-incident";
      yield* sql`
      INSERT INTO maintenance_incidents (id, installation, state, origin, title, suggestion, created, expires)
      VALUES (${incidentId}, 'test-installation', 'repairing', NULL, 'test', 'test', ${Date.now()}, ${Date.now() + 86400000})
    `;
      yield* sql`
      INSERT INTO maintenance_repair_jobs (
        repair_job_id, incident_id, owner, grant_generation, state, revision,
        model_selection_json, execution_targets_json, origin_thread_id, child_thread_id,
        child_project_id, initial_message_id, create_command_id, turn_id, turn_command_id,
        safe_summary, evidence_digest, deadline_at
      ) VALUES (
        ${incidentId}, ${incidentId}, 'local-profile', 1, 'running', 0,
        '{"provider":"claudeAgent","model":"claude-sonnet-4-6"}',
        '{"providerRuntimeExecutionTargetId":"local","workspaceExecutionTargetId":"local","executionTargetId":"local"}',
        NULL, 'repair-unit-child', 'repair-unit-project', 'repair-unit-message',
        'server:maintenance:create:unit', 'repair-unit-turn', 'server:maintenance:turn:unit',
        'Maintenance repair', 'evidence-digest', ${deadline}
      )
    `;
      const decisions = [
        JSON.stringify({ kind: "tool", tool: "probe_original_owner", args: {} }),
        JSON.stringify({
          kind: "finish",
          outcome: "verified-resolved",
          causeCode: "archive.truncated",
          actionCode: "transaction.retried",
          nextStepCode: "none",
        }),
      ];
      const prompts: string[] = [];
      const providerService = {
        runMaintenanceDecision: ({ prompt }: { readonly prompt: string }) => {
          prompts.push(prompt);
          const next = decisions.shift();
          if (!next) return Effect.fail(new Error("Unexpected fake model request."));
          return Effect.succeed(next);
        },
      } as unknown as ProviderServiceShape;
      const callbacks: MaintenanceRepairCallbacks = {
        readIncident: () =>
          Effect.succeed({
            json: JSON.stringify({ phase: "download", note: "fixture" }),
            omissions: [],
            expired: false,
          }),
        probeOriginalOwner: () =>
          Effect.succeed({ revision: 1, state: "failed", safeFacts: ["archive.truncated"] }),
        reconcileReceipt: ({ actionId }) =>
          Effect.succeed({ actionId, revision: 1, state: "proven-absent" }),
        quarantineOwnedPartial: ({ actionId }) =>
          Effect.succeed({
            actionId,
            revision: 1,
            state: "committed",
            receiptId: "receipt-fixture",
          }),
        refreshTrustedMetadata: () =>
          Effect.succeed({
            revision: 1,
            candidateAvailable: true,
            safeFactCodes: ["candidate.available"],
          }),
        retryOriginalTransaction: ({ actionId }) =>
          Effect.succeed({
            actionId,
            revision: 2,
            state: "committed",
            receiptId: "receipt-fixture",
          }),
        verifyHealth: () =>
          Effect.succeed({
            revision: 2,
            outcome: "verified-resolved",
            receiptIds: ["receipt-fixture"],
            factCodes: ["health.ok"],
          }),
      };
      const job: ClaimedRepairJob = {
        repairJobId: incidentId,
        state: "running",
        modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
        executionTargets: {
          providerRuntimeExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
          workspaceExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
          executionTargetId: LOCAL_EXECUTION_TARGET_ID,
        },
        originThreadId: null,
        childId: ThreadId.makeUnsafe("repair-unit-child"),
        childProjectId: "repair-unit-project",
        initialMessageId: MessageId.makeUnsafe("repair-unit-message"),
        createCommandId: "server:maintenance:create:unit",
        turnId: TurnId.makeUnsafe("repair-unit-turn"),
        turnCommandId: "server:maintenance:turn:unit",
        safeSummary: "Maintenance repair",
        evidenceDigest: "evidence-digest",
        deadlineAt: deadline,
        decisionCount: 0,
        decisionInflight: false,
      };
      let dispatchValidations = 0;
      const result = yield* runRepairAgent({
        sql,
        job,
        providerService,
        callbacks,
        validateModelDispatch: () => Effect.sync(() => (dispatchValidations += 1)),
      });
      assert.equal(dispatchValidations, 2);
      assert.equal(result.verification.outcome, "verified-resolved");
      assert.deepEqual(result.receiptIds, ["receipt-fixture"]);
      assert.equal(decisions.length, 0);
      assert.equal(prompts.length, 2);
      assert.include(prompts[0]!, "Cause codes:");
      const counts = yield* sql<{ readonly actionCount: number; readonly decisionCount: number }>`
      SELECT action_count AS "actionCount", decision_count AS "decisionCount"
      FROM maintenance_repair_jobs WHERE repair_job_id = ${incidentId}
    `;
      assert.deepEqual(counts, [{ actionCount: 3, decisionCount: 2 }]);
      const actionStates = yield* sql<{ readonly state: string }>`
        SELECT state FROM maintenance_repair_actions WHERE repair_job_id = ${incidentId}
        ORDER BY intent_at, action_id
      `;
      assert.isTrue(actionStates.every(({ state }) => state === "complete"));
      const reserve = (
        ordinal: number,
        tool: "quarantine_owned_partial" | "retry_original_transaction",
      ) =>
        reserveRepairAction(sql, {
          repairJobId: incidentId,
          actionId: actionId(incidentId, ordinal),
          tool,
          expectedRevision: 2,
          createdAt: new Date().toISOString(),
        });
      yield* reserve(97, "quarantine_owned_partial");
      yield* reserve(98, "retry_original_transaction");
      assert.isTrue(
        yield* Effect.isFailure(reserve(96, "quarantine_owned_partial")),
        "a second quarantine must exceed its independent mutation budget",
      );
      assert.isTrue(
        yield* Effect.isFailure(reserve(95, "retry_original_transaction")),
        "a second retry must exceed its independent retry budget",
      );
      const budgets = yield* sql<{
        readonly mutationCount: number;
        readonly retryCount: number;
      }>`
        SELECT mutation_count AS "mutationCount", retry_count AS "retryCount"
        FROM maintenance_repair_jobs WHERE repair_job_id = ${incidentId}
      `;
      assert.deepEqual(budgets, [{ mutationCount: 1, retryCount: 1 }]);
      const lateReceiptId = actionId(incidentId, 99);
      const intentAt = new Date().toISOString();
      yield* reserveRepairAction(sql, {
        repairJobId: incidentId,
        actionId: lateReceiptId,
        tool: "probe_original_owner",
        expectedRevision: 2,
        createdAt: intentAt,
      });
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE maintenance_incidents SET state='cancelled' WHERE id=${incidentId}`;
          yield* sql`UPDATE maintenance_repair_jobs SET state='blocked', grant_generation=2 WHERE repair_job_id=${incidentId}`;
        }),
      );
      yield* settleRepairAction(sql, {
        repairJobId: incidentId,
        actionId: lateReceiptId,
        state: "complete",
        receiptJson: JSON.stringify({ state: "already-fixed" }),
        revision: 3,
      });
      const settled = yield* sql<{ readonly state: string; readonly receiptJson: string | null }>`
        SELECT state, receipt_json AS "receiptJson" FROM maintenance_repair_actions
        WHERE repair_job_id=${incidentId} AND action_id=${lateReceiptId}
      `;
      assert.equal(settled[0]?.state, "complete");
      assert.deepEqual(JSON.parse(settled[0]?.receiptJson ?? "null"), { state: "already-fixed" });
      const revision = yield* sql<{ readonly revision: number }>`
        SELECT revision FROM maintenance_repair_jobs WHERE repair_job_id=${incidentId}
      `;
      assert.equal(revision[0]?.revision, 2);
      yield* sql`UPDATE maintenance_incidents SET expires=0 WHERE id=${incidentId}`;
      assert.isTrue(yield* Effect.isFailure(requireRepairing(sql, incidentId)));
      assert.isTrue(
        yield* Effect.isFailure(beginDecision(sql, incidentId, new Date().toISOString())),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
