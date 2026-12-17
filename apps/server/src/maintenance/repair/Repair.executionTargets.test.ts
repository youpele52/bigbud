import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas";
import { describe, expect, it } from "vitest";

import {
  isLocalRepairExecutionTargets,
  localRepairExecutionTargets,
  normalizeRepairExecutionTargets,
} from "./Repair.executionTargets.ts";

describe("maintenance repair execution targets", () => {
  it("normalizes an omitted selection to the local execution host", () => {
    const targets = normalizeRepairExecutionTargets({});
    expect(targets).toEqual(localRepairExecutionTargets());
    expect(isLocalRepairExecutionTargets(targets)).toBe(true);
  });

  it("rejects malformed or unknown target selection fields", () => {
    expect(normalizeRepairExecutionTargets({ executionTargetId: " " })).toBeNull();
    expect(normalizeRepairExecutionTargets({ extra: "local" })).toBeNull();
    expect(normalizeRepairExecutionTargets(null)).toBeNull();
  });

  it("normalizes valid non-local hosts without treating them as local", () => {
    const targets = normalizeRepairExecutionTargets({
      providerRuntimeExecutionTargetId: LOCAL_EXECUTION_TARGET_ID,
      workspaceExecutionTargetId: "host-1",
    });
    expect(targets?.workspaceExecutionTargetId).toBe("host-1");
    expect(isLocalRepairExecutionTargets(targets)).toBe(false);
  });
});
