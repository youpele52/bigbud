import { PROVIDER_INTERACTION_MODES, RUNTIME_MODES } from "@bigbud/contracts";
import { deriveProviderModes, selectionFromLegacy } from "@bigbud/shared/providerModes";
import { describe, expect, it } from "vitest";

import {
  mapCodexRuntimeMode,
  mapCodexTurnSandboxPolicy,
} from "../../../codex/codexAppServerManager.utils.ts";
import { seedProviderModeGroups } from "../../providerModeGroups.ts";
import {
  CODEX_PERMISSION_PROFILES,
  codexInteractionModeForTurn,
  codexModeGroup,
  codexPermissionsGroup,
} from "./Provider.modes.ts";

describe("Codex native modes", () => {
  it("publishes the collaboration modes and the built-in permission profiles", () => {
    expect(codexModeGroup().options.map((option) => option.id)).toEqual(["default", "plan"]);
    const permissions = codexPermissionsGroup();
    expect(permissions.carriesAccess).toBe(true);
    expect(permissions.apply).toBe("next-turn");
    expect(permissions.options.map((option) => [option.id, option.grantsAccess])).toEqual([
      [":read-only", "approval-required"],
      [":workspace", "auto-accept-edits"],
      [":danger-full-access", "full-access"],
    ]);
    expect(permissions.options.every((option) => option.available !== false)).toBe(true);
    expect(seedProviderModeGroups("codex").map((group) => group.id)).toEqual([
      "mode",
      "permissions",
    ]);
  });

  it("maps every legacy combination to today's sandbox and collaboration mode", () => {
    const groups = seedProviderModeGroups("codex");
    for (const runtimeMode of RUNTIME_MODES) {
      for (const interactionMode of PROVIDER_INTERACTION_MODES) {
        const selection = selectionFromLegacy(groups, runtimeMode, interactionMode);
        expect(selection?.mode?.option).toBe(interactionMode);
        const profile = selection?.permissions?.option as keyof typeof CODEX_PERMISSION_PROFILES;
        expect(CODEX_PERMISSION_PROFILES[profile]).toBe(runtimeMode);
        expect(deriveProviderModes(groups, selection!)).toEqual({ runtimeMode, interactionMode });
      }
    }
  });

  it("pins each profile to the sandbox bigbud sends for its level", () => {
    const sandboxes = Object.entries(CODEX_PERMISSION_PROFILES).map(([profile, level]) => [
      profile,
      mapCodexRuntimeMode(level).sandbox,
      mapCodexTurnSandboxPolicy(level).type,
    ]);
    expect(sandboxes).toEqual([
      [":read-only", "read-only", "readOnly"],
      [":workspace", "workspace-write", "workspaceWrite"],
      [":danger-full-access", "danger-full-access", "dangerFullAccess"],
    ]);
  });

  it("runs the selected collaboration mode, else the legacy plan value", () => {
    expect(codexInteractionModeForTurn({ selectedOption: "plan", interactionMode: "plan" })).toBe(
      "plan",
    );
    expect(
      codexInteractionModeForTurn({ selectedOption: undefined, interactionMode: "plan" }),
    ).toBe("plan");
    expect(
      codexInteractionModeForTurn({ selectedOption: undefined, interactionMode: undefined }),
    ).toBeUndefined();
    expect(
      codexInteractionModeForTurn({ selectedOption: "bogus", interactionMode: "default" }),
    ).toBe("default");
  });
});
