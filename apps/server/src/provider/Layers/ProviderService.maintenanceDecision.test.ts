import { Effect } from "effect";
import { expect, it } from "vitest";

import { ProviderAdapterValidationError } from "../Errors.ts";
import { makeMaintenanceDecisionOperations } from "./ProviderService.maintenanceDecision.ts";

const makeOperations = () =>
  makeMaintenanceDecisionOperations({
    registry: { getByProvider: () => Effect.die("adapter lookup must not run") } as never,
    sql: undefined as never,
    serverSettings: { getSettings: Effect.die("settings lookup must not run") } as never,
    isProviderComposed: () => true,
  });

const validRequest = {
  repairJobId: "incident-valid",
  modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
  prompt: "Return one structured repair decision.",
};

it.each([
  ["empty repair id", { ...validRequest, repairJobId: "" }],
  ["oversized repair id", { ...validRequest, repairJobId: "x".repeat(257) }],
  ["invalid model selection", { ...validRequest, modelSelection: { provider: "unknown" } }],
  [
    "oversized model selection",
    { ...validRequest, modelSelection: { provider: "claudeAgent", model: "x".repeat(4_100) } },
  ],
  ["empty prompt", { ...validRequest, prompt: "" }],
  ["oversized prompt", { ...validRequest, prompt: "x".repeat(32_001) }],
])("rejects %s before authorization or provider access", async (_label, request) => {
  const operations = makeOperations();
  const error = await Effect.runPromise(
    operations.runMaintenanceDecision!(request as never).pipe(Effect.flip),
  );
  expect(error).toBeInstanceOf(ProviderAdapterValidationError);
  expect(error).toMatchObject({ operation: "maintenance-decision" });
});
