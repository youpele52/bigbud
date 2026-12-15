import {
  CommandId,
  EventId,
  LOCAL_EXECUTION_TARGET_ID,
  ProjectId,
} from "@bigbud/contracts/core/baseSchemas";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { getOrchestrationThread } from "../../orchestration/Services/OrchestrationEngine.ts";
import type { OrchestrationEngineShape } from "../../orchestration/Services/OrchestrationEngine.ts";
import type { ProviderServiceShape } from "../../provider/Services/ProviderService.ts";
import { resolveProviderSessionExecutionTargets } from "../../provider/providerSessionExecutionTargets.ts";
import type {
  ClaimedRepairJob,
  MaintenanceRepairCallbacks,
  MaintenanceRepairStartResult,
  MaintenanceRepairVerification,
} from "./Repair.types.ts";
import { loadRepairJob, requireRepairing } from "./Repair.persistence.ts";
import { deliverMaintenanceReport } from "./Repair.report.ts";
import { runRepairAgent } from "./Repair.execute.ts";
import { assertSafeRepairOutput, stableRepairId } from "./Repair.validation.ts";

const creationTime = (deadlineAt: string) =>
  new Date(Date.parse(deadlineAt) - 30 * 60 * 1000).toISOString();

function localTargets(job: ClaimedRepairJob): boolean {
  if (!job.executionTargets) return false;
  const target = job.executionTargets;
  if (
    Object.values(target).some(
      (value) => value !== null && value !== undefined && typeof value !== "string",
    )
  )
    return false;
  const normalized = resolveProviderSessionExecutionTargets({
    providerRuntimeExecutionTargetId: target.providerRuntimeExecutionTargetId as
      | string
      | null
      | undefined,
    workspaceExecutionTargetId: target.workspaceExecutionTargetId as string | null | undefined,
    executionTargetId: target.executionTargetId as string | null | undefined,
  });
  return Object.values(normalized).every((value) => value === LOCAL_EXECUTION_TARGET_ID);
}

const blockBeforeChild = Effect.fn("blockMaintenanceRepairBeforeChild")(function* (
  sql: SqlClient.SqlClient,
  incidentId: string,
  reason: string,
) {
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const job = yield* sql`
        UPDATE maintenance_repair_jobs SET state = 'blocked'
        WHERE repair_job_id = ${incidentId} AND state IN ('claimed', 'creating')
          AND EXISTS (
            SELECT 1 FROM maintenance_incidents incident
            WHERE incident.id = ${incidentId} AND incident.state = 'repairing'
          ) RETURNING repair_job_id
      `;
      if (job.length === 0)
        return yield* Effect.fail(new Error("Repair authority is no longer active."));
      const incident = yield* sql`
        UPDATE maintenance_incidents SET state = 'blocked', detail = ${reason}
        WHERE id = ${incidentId} AND state = 'repairing' RETURNING id
      `;
      if (incident.length === 0)
        return yield* Effect.fail(new Error("Repair incident changed during block."));
    }),
  );
});

const ensurePrivateChild = Effect.fn("ensurePrivateRepairChild")(function* (input: {
  readonly sql: SqlClient.SqlClient;
  readonly engine: OrchestrationEngineShape;
  readonly job: ClaimedRepairJob;
}) {
  const { job } = input;
  yield* requireRepairing(input.sql, job.repairJobId);
  const createdAt = creationTime(job.deadlineAt);
  const projectId = ProjectId.makeUnsafe(job.childProjectId);
  yield* input.engine.dispatch({
    type: "project.create",
    commandId: CommandId.makeUnsafe("server:maintenance:project:create:private-v1"),
    projectId,
    title: "Maintenance",
    workspaceRoot: null,
    defaultModelSelection: null,
    createdAt: new Date(0).toISOString(),
  });
  yield* requireRepairing(input.sql, job.repairJobId);
  yield* input.engine.dispatch({
    type: "thread.create",
    commandId: CommandId.makeUnsafe(job.createCommandId),
    threadId: job.childId,
    projectId,
    title: job.safeSummary,
    purpose: "standard",
    providerRuntimeExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
    workspaceExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
    executionTargetId: LOCAL_EXECUTION_TARGET_ID,
    modelSelection: job.modelSelection!,
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt,
  });
  const child = yield* getOrchestrationThread(input.engine, job.childId);
  if (!child || child.deletedAt !== null || child.deletingAt !== null) {
    return yield* Effect.fail(new Error("Repair child thread could not be confirmed."));
  }
  yield* input.sql.withTransaction(
    Effect.gen(function* () {
      const updatedJob = yield* input.sql`
        UPDATE maintenance_repair_jobs SET state = 'running', child_thread_id = ${job.childId}
        WHERE repair_job_id = ${job.repairJobId} AND state = 'creating'
          AND EXISTS (
            SELECT 1 FROM maintenance_incidents incident
            WHERE incident.id = ${job.repairJobId} AND incident.state = 'repairing'
          ) RETURNING repair_job_id
      `;
      if (updatedJob.length === 0)
        return yield* Effect.fail(new Error("Repair child creation lost its claim."));
      const updatedIncident = yield* input.sql`
        UPDATE maintenance_incidents SET child = ${job.childId}
        WHERE id = ${job.repairJobId} AND state = 'repairing' RETURNING id
      `;
      if (updatedIncident.length === 0)
        return yield* Effect.fail(new Error("Repair incident changed before child link."));
    }),
  );
  const activityId = EventId.makeUnsafe(
    `maintenance-start:${stableRepairId("started", job.repairJobId)}`,
  );
  yield* input.engine.dispatch({
    type: "thread.activity.append",
    commandId: CommandId.makeUnsafe(
      `server:maintenance:status:${stableRepairId("started-command", job.repairJobId)}`,
    ),
    threadId: job.childId,
    activity: {
      id: activityId,
      kind: "maintenance.repair.started",
      tone: "info",
      summary: "Maintenance repair started.",
      payload: { incidentId: job.repairJobId },
      turnId: null,
      createdAt,
    },
    createdAt,
  });
});

const recoverWithoutModel = Effect.fn("recoverRepairWithoutModelReplay")(function* (input: {
  readonly sql: SqlClient.SqlClient;
  readonly engine: OrchestrationEngineShape;
  readonly job: ClaimedRepairJob;
  readonly callbacks: MaintenanceRepairCallbacks;
}) {
  yield* requireRepairing(input.sql, input.job.repairJobId);
  const checked = yield* Effect.result(
    input.callbacks.verifyHealth({ repairJobId: input.job.repairJobId }),
  );
  const verification = Result.isSuccess(checked)
    ? checked.success
    : {
        revision: 0,
        outcome: "unresolved" as const,
        receiptIds: [],
        factCodes: [],
      };
  try {
    assertSafeRepairOutput("verify_health", verification);
  } catch {
    return yield* Effect.fail(new Error("Recovery verification returned invalid facts."));
  }
  yield* deliverMaintenanceReport({
    sql: input.sql,
    engine: input.engine,
    job: input.job,
    verification,
    receiptIds: verification.receiptIds,
    actionCode: "unknown",
  });
  if (input.job.childId) {
    if (verification.outcome === "blocked" || verification.outcome === "unresolved") {
      return {
        state: "blocked",
        reason: "decision-ambiguous",
        childId: input.job.childId,
      } as const;
    }
    return {
      state: verification.outcome === "verified-resolved" ? "resolved" : "waiting",
      childId: input.job.childId,
      turnId: input.job.turnId,
    } as const;
  }
  return { state: "blocked", reason: "decision-ambiguous" } as const;
});

export const startMaintenanceRepair = Effect.fn("startMaintenanceRepair")(function* (input: {
  readonly repairJobId: string;
  readonly sql: SqlClient.SqlClient;
  readonly orchestrationEngine: OrchestrationEngineShape;
  readonly providerService: ProviderServiceShape;
  readonly serverSettings: import("../../ws/serverSettings.ts").ServerSettingsShape;
  readonly callbacks: MaintenanceRepairCallbacks;
}): Effect.fn.Return<MaintenanceRepairStartResult, Error> {
  const job = yield* loadRepairJob(input.sql, input.repairJobId);
  if (!job) return yield* Effect.fail(new Error("Claimed maintenance repair job was not found."));
  const incident = yield* input.sql<{ readonly state: string; readonly expires: number }>`
    SELECT state, expires FROM maintenance_incidents WHERE id = ${input.repairJobId}
  `;
  if (incident[0]?.state !== "repairing") {
    return { state: "blocked", reason: "grant-revoked", childId: job.childId } as const;
  }
  if (incident[0].expires <= Date.now() || Date.parse(job.deadlineAt) <= Date.now()) {
    yield* blockBeforeChild(
      input.sql,
      job.repairJobId,
      "Repair authorization expired before work started.",
    );
    return { state: "blocked", reason: "incident-expired" } as const;
  }
  if (job.state === "blocked") {
    return {
      state: "blocked",
      reason: job.modelSelection ? "isolation-unavailable" : "no-accepted-model",
    } as const;
  }
  if (job.state === "waiting") {
    return { state: "waiting", childId: job.childId, turnId: job.turnId } as const;
  }
  if (job.state === "resolved") {
    return { state: "resolved", childId: job.childId, turnId: job.turnId } as const;
  }
  if (job.state === "running")
    return yield* recoverWithoutModel({
      sql: input.sql,
      engine: input.orchestrationEngine,
      job,
      callbacks: input.callbacks,
    });
  if (!job.modelSelection) {
    yield* blockBeforeChild(
      input.sql,
      job.repairJobId,
      "No eligible accepted human provider and model are available.",
    );
    return { state: "blocked", reason: "no-accepted-model" } as const;
  }
  if (!localTargets(job)) {
    yield* blockBeforeChild(
      input.sql,
      job.repairJobId,
      "The accepted model execution target is not a verified local target.",
    );
    return { state: "blocked", reason: "provider-unavailable" } as const;
  }
  const isSupported = input.providerService.supportsMaintenanceDecision;
  const supported = isSupported ? yield* isSupported(job.modelSelection.provider) : false;
  if (!supported || !input.providerService.runMaintenanceDecision) {
    yield* blockBeforeChild(
      input.sql,
      job.repairJobId,
      "The accepted provider has no qualified isolated repair decision runtime.",
    );
    return { state: "blocked", reason: "isolation-unavailable" } as const;
  }
  if (job.state === "claimed") {
    const claimed = yield* input.sql`
      UPDATE maintenance_repair_jobs SET state = 'creating'
      WHERE repair_job_id = ${job.repairJobId} AND state = 'claimed'
        AND EXISTS (
          SELECT 1 FROM maintenance_incidents incident
          WHERE incident.id = ${job.repairJobId} AND incident.state = 'repairing'
        ) RETURNING repair_job_id
    `;
    if (claimed.length === 0) return yield* Effect.fail(new Error("Repair start claim was lost."));
  }
  const creatingJob = { ...job, state: "creating" as const };
  yield* ensurePrivateChild({
    sql: input.sql,
    engine: input.orchestrationEngine,
    job: creatingJob,
  });
  const runningJob = { ...job, state: "running" as const };
  const agentResult = yield* Effect.result(
    runRepairAgent({
      sql: input.sql,
      job: runningJob,
      providerService: input.providerService,
      callbacks: input.callbacks,
    }),
  );
  if (Result.isFailure(agentResult)) {
    const recovery = yield* Effect.result(
      input.callbacks.verifyHealth({ repairJobId: job.repairJobId }),
    );
    const verification = Result.isSuccess(recovery)
      ? recovery.success
      : { revision: 0, outcome: "unresolved" as const, receiptIds: [], factCodes: [] };
    try {
      assertSafeRepairOutput("verify_health", verification);
    } catch {
      return yield* Effect.fail(new Error("Repair failure could not be safely verified."));
    }
    const result = yield* deliverMaintenanceReport({
      sql: input.sql,
      engine: input.orchestrationEngine,
      job: runningJob,
      verification,
      receiptIds: verification.receiptIds,
      actionCode: verification.outcome === "verified-resolved" ? "already.healthy" : "unknown",
    });
    return reportResult(job, result.outcome);
  }
  const result = yield* deliverMaintenanceReport({
    sql: input.sql,
    engine: input.orchestrationEngine,
    job: runningJob,
    verification: agentResult.success.verification,
    receiptIds: agentResult.success.receiptIds,
    actionCode: agentResult.success.actionCode,
  });
  return reportResult(job, result.outcome);
});
function reportResult(
  job: ClaimedRepairJob,
  outcome: MaintenanceRepairVerification["outcome"],
): MaintenanceRepairStartResult {
  if (outcome === "verified-resolved")
    return { state: "resolved", childId: job.childId, turnId: job.turnId };
  if (outcome === "waiting-for-activation")
    return { state: "waiting", childId: job.childId, turnId: job.turnId };
  return { state: "blocked", reason: "decision-ambiguous", childId: job.childId };
}
