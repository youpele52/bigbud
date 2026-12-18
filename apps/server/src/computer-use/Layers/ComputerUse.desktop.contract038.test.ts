/**
 * Fixture conformance guard (lean upgrade M4) for Driver 0.38: see
 * `ComputerUse.desktop.contract.testSupport.ts`.
 */
import type { ComputerUseAction } from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { executeForegroundDesktopComputerUse as executeDesktopComputerUse } from "./ComputerUse.desktop.testHelpers.ts";
import { executeDesktopComputerUse as executeBackgroundComputerUse } from "./ComputerUse.desktop.ts";
import { createDesktopTargets } from "./ComputerUse.desktop.interaction.ts";
import {
  ACTIONS,
  THREAD_ID,
  assertDeclaredArguments,
  loadLiveSchemas,
  recordingDriver,
  type RecordedCall,
} from "./ComputerUse.desktop.contract.testSupport.ts";

const SCHEMAS = loadLiveSchemas("0.38.0");

describe("desktop arguments conform to the Driver 0.38 input schemas", () => {
  it.each(
    ACTIONS.filter(
      (action) =>
        !(action.action === "check_permissions" && action.prompt === true) &&
        !(action.action === "launch_app" && process.platform !== "darwin"),
    ).map((action) => [JSON.stringify(action), action] as const),
  )("background %s", async (_label, action) => {
    const calls: RecordedCall[] = [];
    const driver = recordingDriver(calls);
    const interaction = { deliveryMode: "background" as const, targets: createDesktopTargets() };
    await Effect.runPromise(
      executeBackgroundComputerUse(
        THREAD_ID,
        driver,
        { action: "capture", surface: "desktop" },
        undefined,
        interaction,
      ),
    );
    await Effect.runPromise(
      executeBackgroundComputerUse(THREAD_ID, driver, action, undefined, interaction),
    );
    assertDeclaredArguments(SCHEMAS, calls);
    for (const call of calls.filter((call) =>
      ["click", "drag", "scroll", "type_text", "press_key", "hotkey"].includes(call.name),
    )) {
      expect(call.args.delivery_mode).toBe("background");
    }
    expect(calls.some((call) => call.name === "bring_to_front")).toBe(false);
  });
  it("rejects an undeclared argument injected into a recorded call", async () => {
    const calls: RecordedCall[] = [];
    await Effect.runPromise(
      executeDesktopComputerUse(THREAD_ID, recordingDriver(calls), {
        action: "click",
        x: 10,
        y: 20,
        surface: "desktop",
      } as ComputerUseAction),
    );
    const click = calls.find((call) => call.name === "click");
    expect(click).toBeDefined();
    assertDeclaredArguments(SCHEMAS, calls);
    click!.args = { ...click!.args, bogus_field: 1 };
    expect(() => assertDeclaredArguments(SCHEMAS, calls)).toThrow(/click\.bogus_field is declared/);
    // And a missing required key is caught the same way.
    expect(() => assertDeclaredArguments(SCHEMAS, [{ name: "type_text", args: {} }])).toThrow(
      /type_text sends required text/,
    );
  });

  it.each(ACTIONS.map((action) => [JSON.stringify(action), action] as const))(
    "%s",
    async (_label, action) => {
      const calls: RecordedCall[] = [];
      await Effect.runPromise(
        executeDesktopComputerUse(THREAD_ID, recordingDriver(calls), {
          ...action,
          surface: "desktop",
        } as ComputerUseAction),
      );
      if (action.action !== "doctor") expect(calls.length).toBeGreaterThan(0);
      assertDeclaredArguments(SCHEMAS, calls);
    },
  );
});
