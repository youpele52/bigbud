import { RUNTIME_MODES, ThreadId } from "@bigbud/contracts";
import {
  deriveProviderModes,
  selectionFromLegacy,
  validateProviderModeSelection,
} from "@bigbud/shared/providerModes";
import { describe, expect, it } from "vitest";

import { bigbudAccessGroup, seedProviderModeGroups } from "../../providerModeGroups.ts";
import { validateMuseStart } from "./Adapter.session.ts";
import { musePermissionsGroup, resolveMuseSessionPermissions } from "./Provider.modes.ts";
import {
  MUSE_SUPPORTED_RUNTIME_MODES,
  resolveMusePermissionSelection,
} from "./Provider.permissions.ts";

describe("Muse native permissions", () => {
  it("publishes the four profiles with only the qualified one available", () => {
    const group = musePermissionsGroup();
    expect(group.carriesAccess).toBe(true);
    expect(
      group.options.map((option) => [option.id, option.available !== false, option.grantsAccess]),
    ).toEqual([
      [":read-only", false, "approval-required"],
      [":ask-me", true, "auto-accept-edits"],
      [":auto-review", false, "auto-accept-edits"],
      [":unrestricted", false, "full-access"],
    ]);
    expect(group.options.find((option) => option.id === ":auto-review")?.requiresAccess).toBe(
      "full-access",
    );
    expect(seedProviderModeGroups("muse")).toEqual([group]);
    expect(
      validateProviderModeSelection([group], { permissions: { option: ":unrestricted" } }),
    ).toHaveLength(1);
  });

  it("keeps the legacy mapping of the previous Access seed", () => {
    const previous = bigbudAccessGroup({ levels: MUSE_SUPPORTED_RUNTIME_MODES, plan: "rejected" });
    const groups = [musePermissionsGroup()];
    expect(Object.keys(groups[0]!.legacySelection).toSorted()).toEqual(
      Object.keys(previous.legacySelection).toSorted(),
    );
    for (const runtimeMode of RUNTIME_MODES) {
      const before = selectionFromLegacy([previous], runtimeMode, "default");
      const after = selectionFromLegacy(groups, runtimeMode, "default");
      expect(after === undefined, runtimeMode).toBe(before === undefined);
      if (!before || !after) continue;
      expect(deriveProviderModes(groups, after)).toEqual(deriveProviderModes([previous], before));
      expect(after.permissions?.option).toBe(":ask-me");
    }
  });

  it("starts the qualified profile and refuses anything else", () => {
    for (const runtimeMode of RUNTIME_MODES) {
      expect(resolveMuseSessionPermissions({ selectedProfile: undefined, runtimeMode })).toEqual(
        resolveMusePermissionSelection(runtimeMode),
      );
    }
    expect(
      resolveMuseSessionPermissions({
        selectedProfile: ":ask-me",
        runtimeMode: "auto-accept-edits",
      }),
    ).toEqual({
      supported: true,
      selection: { permissionProfile: ":ask-me", approvalMode: "promptUnmatched" },
    });
    expect(
      resolveMuseSessionPermissions({ selectedProfile: ":ask-me", runtimeMode: "full-access" })
        .supported,
    ).toBe(false);
    const unqualified = resolveMuseSessionPermissions({
      selectedProfile: ":unrestricted",
      runtimeMode: "auto-accept-edits",
    });
    expect(unqualified.supported).toBe(false);
  });

  it("applies the selection when a session starts", () => {
    const start = {
      threadId: ThreadId.make("thread-muse-modes"),
      runtimeMode: "auto-accept-edits" as const,
      modelSelection: { provider: "muse" as const, model: "muse-spark-1.3", subProviderID: "meta" },
    };
    expect(
      validateMuseStart({ ...start, providerModeSelection: { permissions: { option: ":ask-me" } } })
        .selection,
    ).toEqual({ permissionProfile: ":ask-me", approvalMode: "promptUnmatched" });
    expect(validateMuseStart(start).selection.permissionProfile).toBe(":ask-me");
    expect(() =>
      validateMuseStart({
        ...start,
        providerModeSelection: { permissions: { option: ":unrestricted" } },
      }),
    ).toThrow(/not qualified/);
  });
});
