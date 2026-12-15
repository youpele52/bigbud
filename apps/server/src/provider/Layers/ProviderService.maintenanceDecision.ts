import { Effect, Schema } from "effect";
import { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { ProviderKind } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { ProviderAdapterValidationError } from "../Errors.ts";
import type { ProviderAdapterRegistryShape } from "../Services/ProviderAdapterRegistry.ts";
import type { ProviderServiceShape } from "../Services/ProviderService.ts";
import type { ServerSettingsShape } from "../../ws/serverSettings.ts";

const MAX_REPAIR_JOB_ID_CHARS = 256;
const MAX_MODEL_SELECTION_CHARS = 4_096;
const MAX_PROMPT_CHARS = 32_000;

function serializeModelSelection(value: unknown): string | undefined {
  if (!Schema.is(ModelSelection)(value)) return undefined;
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

export function makeMaintenanceDecisionOperations(input: {
  readonly registry: ProviderAdapterRegistryShape;
  readonly sql: SqlClient.SqlClient;
  readonly serverSettings: ServerSettingsShape;
  readonly isProviderComposed: (provider: ProviderKind) => boolean;
}) {
  const supportsMaintenanceDecision: ProviderServiceShape["supportsMaintenanceDecision"] =
    Effect.fn("supportsMaintenanceDecision")(function* (provider) {
      if (!input.isProviderComposed(provider)) return false;
      const settings = yield* input.serverSettings.getSettings.pipe(
        Effect.catch(() => Effect.succeed(null)),
      );
      if (!settings || settings.providers[provider]?.enabled !== true) return false;
      const adapter = yield* input.registry
        .getByProvider(provider)
        .pipe(Effect.catch(() => Effect.succeed(null)));
      return adapter?.runMaintenanceDecision !== undefined;
    });

  const runMaintenanceDecision: ProviderServiceShape["runMaintenanceDecision"] = Effect.fn(
    "runMaintenanceDecision",
  )(function* (request) {
    const provider =
      typeof request?.modelSelection === "object" &&
      request.modelSelection !== null &&
      "provider" in request.modelSelection &&
      typeof request.modelSelection.provider === "string"
        ? request.modelSelection.provider
        : "unknown";
    const selectionJson = serializeModelSelection(request?.modelSelection);
    if (
      !request ||
      typeof request !== "object" ||
      typeof request.repairJobId !== "string" ||
      request.repairJobId.length === 0 ||
      request.repairJobId.length > MAX_REPAIR_JOB_ID_CHARS ||
      selectionJson === undefined ||
      selectionJson.length > MAX_MODEL_SELECTION_CHARS
    ) {
      return yield* new ProviderAdapterValidationError({
        provider,
        operation: "maintenance-decision",
        issue: "Repair decision identity or model selection is invalid.",
      });
    }
    if (
      typeof request.prompt !== "string" ||
      request.prompt.length === 0 ||
      request.prompt.length > MAX_PROMPT_CHARS
    ) {
      return yield* new ProviderAdapterValidationError({
        provider,
        operation: "maintenance-decision",
        issue: "Repair decision input exceeds the bounded private prompt limit.",
      });
    }
    const binding = yield* input.sql<{
      readonly state: string;
      readonly incidentState: string;
      readonly decisionInflight: number;
      readonly deadlineAt: string;
      readonly selection: string;
    }>`
      SELECT job.state, job.model_selection_json AS selection, incident.state AS "incidentState",
        job.decision_inflight AS "decisionInflight", job.deadline_at AS "deadlineAt"
      FROM maintenance_repair_jobs AS job
      JOIN maintenance_incidents AS incident ON incident.id = job.incident_id
      WHERE job.repair_job_id = ${request.repairJobId} AND incident.expires > ${Date.now()} AND job.grant_generation = 1
    `.pipe(
      Effect.mapError(
        () =>
          new ProviderAdapterValidationError({
            provider,
            operation: "maintenance-decision",
            issue: "Repair authorization could not be verified.",
          }),
      ),
    );
    if (
      binding[0]?.state !== "running" ||
      binding[0]?.incidentState !== "repairing" ||
      binding[0]?.decisionInflight !== 1 ||
      binding[0].selection !== selectionJson ||
      !Number.isFinite(Date.parse(binding[0].deadlineAt)) ||
      Date.parse(binding[0]?.deadlineAt ?? "") <= Date.now()
    ) {
      return yield* new ProviderAdapterValidationError({
        provider,
        operation: "maintenance-decision",
        issue: "No current authorized repair decision is active.",
      });
    }
    const settings = yield* input.serverSettings.getSettings.pipe(
      Effect.mapError(
        () =>
          new ProviderAdapterValidationError({
            provider,
            operation: "maintenance-decision",
            issue: "Provider settings are unavailable for isolated repair.",
          }),
      ),
    );
    if (
      !input.isProviderComposed(request.modelSelection.provider) ||
      settings.providers[request.modelSelection.provider]?.enabled !== true
    ) {
      return yield* new ProviderAdapterValidationError({
        provider,
        operation: "maintenance-decision",
        issue: "The selected provider is unavailable or disabled.",
      });
    }
    const adapter = yield* input.registry.getByProvider(request.modelSelection.provider);
    if (!adapter.runMaintenanceDecision) {
      return yield* new ProviderAdapterValidationError({
        provider,
        operation: "maintenance-decision",
        issue: "This provider has no qualified isolated repair decision runtime.",
      });
    }
    return yield* adapter.runMaintenanceDecision(request);
  });

  return { runMaintenanceDecision, supportsMaintenanceDecision } as const;
}
