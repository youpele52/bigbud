import { Effect } from "effect";
import { applyCopilotTurnMode } from "./Adapter.session.mode.ts";
import type { ActiveCopilotSession } from "./Adapter.types.ts";
import { deriveProviderModes, selectionFromLegacy } from "@bigbud/shared/providerModes";
import { describe, expect, it } from "vitest";

import { seedProviderModeGroups } from "../../providerModeGroups.ts";
import { copilotModeForTurn, copilotModeGroup } from "./Provider.modes.ts";

describe("Copilot native modes", () => {
  it("publishes interactive, plan and autopilot with plan and chat mapped back", () => {
    const group = copilotModeGroup();
    expect(group.options.map((option) => option.id)).toEqual(["interactive", "plan", "autopilot"]);
    expect(group.options.find((option) => option.id === "autopilot")?.requiresAccess).toBe(
      "full-access",
    );
    const groups = seedProviderModeGroups("copilot");
    expect(groups.map((entry) => entry.id)).toEqual(["mode", "access"]);
    const plan = selectionFromLegacy(groups, "full-access", "plan");
    expect(plan?.mode?.option).toBe("plan");
    expect(deriveProviderModes(groups, plan!)).toEqual({
      runtimeMode: "full-access",
      interactionMode: "plan",
    });
  });

  it("runs the selected native mode, else the legacy plan value", () => {
    expect(copilotModeForTurn({ selectedOption: "autopilot", interactionMode: "default" })).toBe(
      "autopilot",
    );
    expect(copilotModeForTurn({ selectedOption: undefined, interactionMode: "plan" })).toBe("plan");
    expect(copilotModeForTurn({ selectedOption: "bogus", interactionMode: undefined })).toBe(
      "interactive",
    );
  });
});

it.each([false, undefined])(
  "refuses an unconfirmed Copilot switch (modeApplied=%s)",
  async (modeApplied) => {
    const record = {
      appliedMode: "interactive",
      session: {
        rpc: { mode: { set: async () => ({ modeApplied }), get: async () => "interactive" } },
      },
    } as unknown as ActiveCopilotSession;
    const result = await Effect.runPromise(
      Effect.result(applyCopilotTurnMode(record, { interactionMode: "plan" })),
    );
    expect(result._tag).toBe("Failure");
    expect(record.appliedMode).toBe("interactive");
  },
);
