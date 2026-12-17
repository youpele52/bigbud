import { ExecutionTargetId, LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas";
import * as Schema from "effect/Schema";
import {
  resolveProviderSessionExecutionTargets,
  type ProviderSessionExecutionTargets,
} from "../../provider/providerSessionExecutionTargets.ts";

const TARGET_KEYS = new Set([
  "providerRuntimeExecutionTargetId",
  "workspaceExecutionTargetId",
  "executionTargetId",
]);

export function normalizeRepairExecutionTargets(
  value: unknown,
): ProviderSessionExecutionTargets | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const targets = value as Record<string, unknown>;
  if (
    Object.keys(targets).some((key) => !TARGET_KEYS.has(key)) ||
    Object.values(targets).some(
      (target) => target !== null && target !== undefined && !Schema.is(ExecutionTargetId)(target),
    )
  ) {
    return null;
  }
  return resolveProviderSessionExecutionTargets({
    providerRuntimeExecutionTargetId: targets.providerRuntimeExecutionTargetId as
      | string
      | null
      | undefined,
    workspaceExecutionTargetId: targets.workspaceExecutionTargetId as string | null | undefined,
    executionTargetId: targets.executionTargetId as string | null | undefined,
  });
}

export function isLocalRepairExecutionTargets(
  targets: ProviderSessionExecutionTargets | null,
): boolean {
  return (
    targets !== null &&
    Object.values(targets).every((target) => target === LOCAL_EXECUTION_TARGET_ID)
  );
}

export function localRepairExecutionTargets(): ProviderSessionExecutionTargets {
  return resolveProviderSessionExecutionTargets({
    providerRuntimeExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
    workspaceExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
    executionTargetId: LOCAL_EXECUTION_TARGET_ID,
  });
}
