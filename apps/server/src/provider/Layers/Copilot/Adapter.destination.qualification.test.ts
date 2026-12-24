import { expect, it } from "vitest";
import {
  isolatedCopilotQualified,
  isolatedCopilotQualifiedVersion,
  isolatedCopilotVersion,
} from "./Adapter.destination.linux.ts";
import { openPrivateCopilot } from "./Adapter.destination.sandbox.ts";

// Step 12 of docs/plans/2026-12-23-copilot-download-only-sdk-v2-plan.md: until the pinned CLI is
// requalified, the private route refuses every launch, whatever executable is configured.
it("keeps the isolated route closed until the pinned CLI is requalified", async () => {
  expect(isolatedCopilotQualifiedVersion).not.toBe(isolatedCopilotVersion);
  expect(isolatedCopilotQualified()).toBe(false);
  await expect(
    openPrivateCopilot("/missing/copilot", "/missing", "http://127.0.0.1:1234/v1"),
  ).rejects.toThrow("Unqualified Copilot CLI or protocol version.");
});
