import { deriveProviderModes, selectionFromLegacy } from "@bigbud/shared/providerModes";
import { describe, expect, it } from "vitest";

import { seedProviderModeGroups } from "../../providerModeGroups.ts";
import { claudeModeGroup, claudePermissionModeForTurn } from "./Provider.modes.ts";

describe("Claude native modes", () => {
  it("replaces bigbud's Permissions list with one native list", () => {
    for (const provider of ["claudeAgent", "cliProxy"] as const) {
      const groups = seedProviderModeGroups(provider);
      expect(groups.map((group) => group.id)).toEqual(["mode"]);
      expect(groups[0]?.carriesAccess).toBe(true);
    }
  });

  it("maps every legacy combination to the adapter's existing permission mode", () => {
    const groups = [claudeModeGroup()];
    expect(selectionFromLegacy(groups, "approval-required", "default")).toEqual({
      mode: { option: "default" },
    });
    expect(selectionFromLegacy(groups, "auto-accept-edits", "default")).toEqual({
      mode: { option: "acceptEdits" },
    });
    const plan = selectionFromLegacy(groups, "full-access", "plan");
    expect(plan).toEqual({ mode: { option: "plan", base: "bypassPermissions" } });
    expect(deriveProviderModes(groups, plan!)).toEqual({
      runtimeMode: "full-access",
      interactionMode: "plan",
    });
  });

  it("classifies Auto as Auto-accept edits that needs Full access to choose", () => {
    const groups = [claudeModeGroup()];
    expect(deriveProviderModes(groups, { mode: { option: "auto" } }).runtimeMode).toBe(
      "auto-accept-edits",
    );
    expect(groups[0]?.options.find((option) => option.id === "auto")?.requiresAccess).toBe(
      "full-access",
    );
  });

  it("chooses the turn's permission mode", () => {
    const turn = (
      option: string | undefined,
      interactionMode: "default" | "plan",
      base = "acceptEdits" as const,
    ) =>
      claudePermissionModeForTurn({
        selected: option ? { option } : undefined,
        interactionMode,
        basePermissionMode: base,
      });
    expect(turn(undefined, "default")).toBe("acceptEdits");
    expect(turn("auto", "default")).toBe("auto");
    expect(turn("plan", "plan")).toBe("plan");
    // Bypass needs a session started with it; otherwise the base mode runs.
    expect(turn("bypassPermissions", "default")).toBe("acceptEdits");
  });
});
