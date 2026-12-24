/**
 * Fixture conformance guard for the 0.76.3 candidate profile: every call bigbud
 * makes uses only policy v2 tools with arguments its source-derived schemas
 * declare (`scripts/fixtures/cua-driver/0.76.3/`). Live schemas confirm this in
 * Phase 6; these fixtures qualify no platform.
 */
import type { ComputerUseAction } from "@bigbud/contracts";
import { cuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { executeForegroundDesktopComputerUse } from "./ComputerUse.desktop.testHelpers.ts";
import { executeDesktopComputerUse } from "./ComputerUse.desktop.ts";
import { createDesktopTargets } from "./ComputerUse.desktop.interaction.ts";
import {
  ACTIONS,
  THREAD_ID,
  assertDeclaredArguments,
  loadLiveSchemas,
  recordingDriver,
  type RecordedCall,
} from "./ComputerUse.desktop.contract.testSupport.ts";

const SCHEMAS = loadLiveSchemas("0.76.3");
const ALLOWED = new Set(cuaDriverReleaseProfile("0.76.3").policy.requiredTools);

function assertCandidateCalls(calls: ReadonlyArray<RecordedCall>): void {
  for (const { name } of calls) expect(ALLOWED, `${name} is allowed by policy v2`).toContain(name);
  assertDeclaredArguments(SCHEMAS, calls);
}

describe("desktop arguments conform to the Driver 0.76.3 candidate profile", () => {
  it("covers exactly the policy v2 allowlist", () => {
    expect(Object.keys(SCHEMAS).toSorted()).toEqual([...ALLOWED].toSorted());
  });

  it.each(ACTIONS.map((action) => [JSON.stringify(action), action] as const))(
    "foreground %s",
    async (_label, action) => {
      const calls: RecordedCall[] = [];
      await Effect.runPromise(
        executeForegroundDesktopComputerUse(THREAD_ID, recordingDriver(calls, ALLOWED), {
          ...action,
          surface: "desktop",
        } as ComputerUseAction),
      );
      if (action.action !== "doctor") expect(calls.length).toBeGreaterThan(0);
      assertCandidateCalls(calls);
    },
  );

  it.each(
    ACTIONS.filter(
      (action) =>
        !(action.action === "check_permissions" && action.prompt === true) &&
        !(action.action === "launch_app" && process.platform !== "darwin"),
    ).map((action) => [JSON.stringify(action), action] as const),
  )("background %s", async (_label, action) => {
    const calls: RecordedCall[] = [];
    const driver = recordingDriver(calls, ALLOWED);
    const interaction = { deliveryMode: "background" as const, targets: createDesktopTargets() };
    await Effect.runPromise(
      executeDesktopComputerUse(
        THREAD_ID,
        driver,
        { action: "capture", surface: "desktop" },
        undefined,
        interaction,
      ),
    );
    await Effect.runPromise(
      executeDesktopComputerUse(THREAD_ID, driver, action, undefined, interaction),
    );
    assertCandidateCalls(calls);
  });
});
