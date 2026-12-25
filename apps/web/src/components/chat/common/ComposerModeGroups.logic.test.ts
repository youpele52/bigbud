import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { describe, expect, it } from "vitest";

import { resolveProviderSwitchRuntimeMode } from "../view/chat-view/chat-view-provider-switch.logic";
import {
  applyModeOptionChange,
  displayModeGroups,
  displayModeSelection,
  legacyChangeForSelection,
  partitionModeGroups,
  resolveComposerModeSelection,
} from "./ComposerModeGroups.logic";

const option = (
  id: string,
  grants: "approval-required" | "auto-accept-edits" | "full-access",
  extra: Record<string, unknown> = {},
) => ({ id, label: id, grantsAccess: grants, requiresAccess: grants, ...extra });

const modeGroup: ServerProviderModeGroup = {
  id: "mode",
  label: "Mode",
  origin: "native",
  source: "seed",
  apply: "next-turn",
  carriesAccess: false,
  options: [
    option("default", "approval-required", { isDefault: true }),
    option("plan", "approval-required", { interaction: "plan" }),
  ],
  legacySelection: {
    "approval-required:default": "default",
    "approval-required:plan": "plan",
    "auto-accept-edits:default": "default",
    "auto-accept-edits:plan": "plan",
    "full-access:default": "default",
    "full-access:plan": "plan",
  },
};

const accessGroup: ServerProviderModeGroup = {
  id: "access",
  label: "Access",
  origin: "bigbud",
  source: "seed",
  apply: "restart-session",
  carriesAccess: true,
  options: [option("approval-required", "approval-required"), option("full-access", "full-access")],
  legacySelection: {
    "approval-required:default": "approval-required",
    "approval-required:plan": "approval-required",
    "auto-accept-edits:default": "approval-required",
    "auto-accept-edits:plan": "approval-required",
    "full-access:default": "full-access",
    "full-access:plan": "full-access",
  },
};

const claudeGroup: ServerProviderModeGroup = {
  ...accessGroup,
  id: "claude",
  options: [
    option("default", "approval-required"),
    option("plan", "approval-required", { interaction: "plan" }),
    option("bypassPermissions", "full-access"),
  ],
  legacySelection: {
    "approval-required:default": "default",
    "full-access:default": "bypassPermissions",
    "full-access:plan": "plan",
  },
};

const groups = [modeGroup, accessGroup];

describe("composer mode groups", () => {
  it("splits mode lists from access lists", () => {
    const { modeGroups, accessGroups } = partitionModeGroups(groups);
    expect(modeGroups.map((group) => group.id)).toEqual(["mode"]);
    expect(accessGroups.map((group) => group.id)).toEqual(["access"]);
  });

  it("shows an equivalent listed option for an unlisted legacy level", () => {
    expect(resolveComposerModeSelection(groups, "auto-accept-edits", "default")).toEqual({
      mode: { option: "default" },
      access: { option: "approval-required" },
    });
  });

  it("dispatches only the legacy value that changes", () => {
    const current = { runtimeMode: "full-access", interactionMode: "default" } as const;
    const selection = resolveComposerModeSelection(groups, "full-access", "default");
    const toPlan = applyModeOptionChange(groups, selection, "mode", "plan");
    expect(legacyChangeForSelection(groups, toPlan, current)).toEqual({ interactionMode: "plan" });
    const toSupervised = applyModeOptionChange(groups, selection, "access", "approval-required");
    expect(legacyChangeForSelection(groups, toSupervised, current)).toEqual({
      runtimeMode: "approval-required",
    });
    expect(legacyChangeForSelection(groups, selection, current)).toBeNull();
  });

  it("remembers the previous option when entering plan in an access list", () => {
    const selection = { claude: { option: "bypassPermissions" } };
    const planned = applyModeOptionChange([claudeGroup], selection, "claude", "plan");
    expect(planned).toEqual({ claude: { option: "plan", base: "bypassPermissions" } });
    expect(
      legacyChangeForSelection([claudeGroup], planned, {
        runtimeMode: "full-access",
        interactionMode: "default",
      }),
    ).toEqual({ interactionMode: "plan" });
  });

  describe("a group with a separate plan", () => {
    const separate = [{ ...claudeGroup, separatePlan: true }];
    const planning = { claude: { option: "plan", base: "bypassPermissions" } };

    it("shows Mode and Permissions lists for one stored entry", () => {
      const { modeGroups, accessGroups } = partitionModeGroups(displayModeGroups(separate));
      expect(modeGroups.map((group) => group.label)).toEqual(["Mode"]);
      expect(modeGroups[0]?.options.map((entry) => entry.id)).toEqual(["default", "plan"]);
      expect(accessGroups[0]?.options.map((entry) => entry.id)).toEqual([
        "default",
        "bypassPermissions",
      ]);
      expect(displayModeSelection(separate, planning)).toEqual({
        "claude:plan": { option: "plan" },
        claude: { option: "bypassPermissions" },
      });
      expect(displayModeSelection(separate, { claude: { option: "plan" } }).claude).toEqual({
        option: "default",
      });
    });

    it("turns Plan on and off without losing the permission", () => {
      const start = { claude: { option: "bypassPermissions" } };
      expect(applyModeOptionChange(separate, start, "claude:plan", "plan")).toEqual(planning);
      expect(applyModeOptionChange(separate, planning, "claude:plan", "default")).toEqual(start);
      expect(applyModeOptionChange(separate, start, "claude:plan", "default")).toBe(start);
    });

    it("keeps Plan on when the permission changes", () => {
      expect(applyModeOptionChange(separate, planning, "claude", "default")).toEqual({
        claude: { option: "plan", base: "default" },
      });
    });

    it("leaves other providers' lists as published", () => {
      expect(displayModeGroups([claudeGroup, modeGroup])).toEqual([claudeGroup, modeGroup]);
    });
  });

  it("ignores unknown and unavailable options", () => {
    const selection = { mode: { option: "default" } };
    expect(applyModeOptionChange(groups, selection, "mode", "nope")).toBe(selection);
  });
});

describe("provider switch snapping with groups", () => {
  it("keeps a level the provider runs, even when shown as another option", () => {
    expect(
      resolveProviderSwitchRuntimeMode({
        supportedRuntimeModes: undefined,
        currentRuntimeMode: "auto-accept-edits",
        modeGroups: groups,
      }),
    ).toBeNull();
  });

  it("snaps to the lowest listed level when the provider cannot run the current one", () => {
    expect(
      resolveProviderSwitchRuntimeMode({
        supportedRuntimeModes: undefined,
        currentRuntimeMode: "auto-accept-edits",
        modeGroups: [claudeGroup],
      }),
    ).toBe("approval-required");
  });

  it("keeps the published supported-modes rule first", () => {
    expect(
      resolveProviderSwitchRuntimeMode({
        supportedRuntimeModes: ["auto-accept-edits"],
        currentRuntimeMode: "full-access",
        modeGroups: groups,
      }),
    ).toBe("auto-accept-edits");
  });
});
