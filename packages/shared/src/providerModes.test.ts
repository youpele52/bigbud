import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { describe, expect, it } from "vitest";

import {
  defaultEntriesFromSelection,
  deriveProviderModes,
  effectiveDefaultSelection,
  providerDefaultModes,
  selectionFromDefaultEntries,
  requiredAccessForSelection,
  selectionFromLegacy,
  selectionWithinCeiling,
  validateProviderModeSelection,
} from "./providerModes";

const option = (
  id: string,
  grants: "approval-required" | "auto-accept-edits" | "full-access",
  extra: Partial<ServerProviderModeGroup["options"][number]> = {},
) => ({ id, label: id, grantsAccess: grants, requiresAccess: grants, ...extra });

const accessGroup = (
  levels: ReadonlyArray<"approval-required" | "auto-accept-edits" | "full-access">,
  legacySelection: Record<string, string>,
): ServerProviderModeGroup => ({
  id: "access",
  label: "Access",
  origin: "bigbud",
  source: "seed",
  apply: "restart-session",
  carriesAccess: true,
  options: levels.map((level) => option(level, level)),
  legacySelection,
});

const planGroup: ServerProviderModeGroup = {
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
    "full-access:default": "default",
    "full-access:plan": "plan",
  },
};

/** Claude-like single list where plan is an overlay on the access option. */
const claudeGroup: ServerProviderModeGroup = {
  id: "mode",
  label: "Mode",
  origin: "native",
  source: "live",
  apply: "in-session",
  carriesAccess: true,
  options: [
    option("default", "approval-required"),
    option("acceptEdits", "auto-accept-edits"),
    option("plan", "approval-required", { interaction: "plan" }),
    option("auto", "auto-accept-edits", { requiresAccess: "full-access" }),
    option("bypassPermissions", "full-access"),
  ],
  legacySelection: {
    "approval-required:default": "default",
    "approval-required:plan": "plan",
    "auto-accept-edits:default": "acceptEdits",
    "auto-accept-edits:plan": "plan",
    "full-access:default": "bypassPermissions",
    "full-access:plan": "plan",
  },
};

const fullLegacy = {
  "approval-required:default": "approval-required",
  "approval-required:plan": "approval-required",
  "full-access:default": "full-access",
  "full-access:plan": "full-access",
};

describe("provider mode derivation", () => {
  it("round-trips every listed legacy combination", () => {
    const groups = [planGroup, accessGroup(["approval-required", "full-access"], fullLegacy)];
    for (const runtimeMode of ["approval-required", "full-access"] as const) {
      for (const interactionMode of ["default", "plan"] as const) {
        const selection = selectionFromLegacy(groups, runtimeMode, interactionMode);
        expect(selection).toBeDefined();
        expect(deriveProviderModes(groups, selection!)).toEqual({ runtimeMode, interactionMode });
      }
    }
  });

  it("keeps plan as an overlay on the remembered base option", () => {
    const selection = selectionFromLegacy([claudeGroup], "full-access", "plan");
    expect(selection).toEqual({ mode: { option: "plan", base: "bypassPermissions" } });
    expect(deriveProviderModes([claudeGroup], selection!)).toEqual({
      runtimeMode: "full-access",
      interactionMode: "plan",
    });
  });

  it("is only as open as the tightest access-carrying group", () => {
    const groups = [claudeGroup, accessGroup(["approval-required"], {})];
    expect(
      deriveProviderModes(groups, {
        mode: { option: "bypassPermissions" },
        access: { option: "approval-required" },
      }).runtimeMode,
    ).toBe("approval-required");
  });

  it("treats a provider without access groups as least permissive", () => {
    expect(deriveProviderModes([planGroup], {}).runtimeMode).toBe("approval-required");
  });

  it("returns undefined for a legacy combination the provider does not run", () => {
    const muse = accessGroup(["auto-accept-edits"], {
      "auto-accept-edits:default": "auto-accept-edits",
    });
    expect(selectionFromLegacy([muse], "approval-required", "default")).toBeUndefined();
  });

  it("checks ceilings against the most permissive required access", () => {
    const selection = { mode: { option: "auto" } };
    expect(requiredAccessForSelection([claudeGroup], selection)).toBe("full-access");
    expect(selectionWithinCeiling([claudeGroup], selection, "auto-accept-edits")).toBe(false);
    expect(selectionWithinCeiling([claudeGroup], selection, "full-access")).toBe(true);
  });

  it("reports unknown and unavailable options", () => {
    const groups = [
      {
        ...claudeGroup,
        options: [...claudeGroup.options, option("yolo", "full-access", { available: false })],
      },
    ];
    expect(
      validateProviderModeSelection(groups, {
        mode: { option: "yolo" },
        other: { option: "x" },
      }).map((issue) => issue.kind),
    ).toEqual(["unavailable-option", "unknown-group"]);
    expect(validateProviderModeSelection(groups, { mode: { option: "nope" } })[0]?.kind).toBe(
      "unknown-option",
    );
  });
});

describe("effective default selection", () => {
  const groups = [planGroup, accessGroup(["approval-required", "full-access"], fullLegacy)];

  it("uses the bigbud-wide default when the provider lists it", () => {
    const result = effectiveDefaultSelection({ groups, defaultAccess: "full-access" });
    expect(result?.matchesDefault).toBe(true);
    expect(result?.selection.access).toEqual({ option: "full-access" });
  });

  it("prefers a valid saved override", () => {
    const override = { mode: { option: "default" }, access: { option: "approval-required" } };
    expect(
      effectiveDefaultSelection({ groups, defaultAccess: "full-access", override })?.selection,
    ).toEqual(override);
  });

  it("ignores a stale override and falls back to the default", () => {
    const result = effectiveDefaultSelection({
      groups,
      defaultAccess: "full-access",
      override: { mode: { option: "gone" }, access: { option: "full-access" } },
    });
    expect(result?.overrideIgnored).toBe(true);
    expect(result?.selection.access).toEqual({ option: "full-access" });
  });

  it("never picks a more permissive level when an unlisted lower one exists", () => {
    const result = effectiveDefaultSelection({ groups, defaultAccess: "auto-accept-edits" });
    expect(result?.matchesDefault).toBe(false);
    expect(result?.selection.access).toEqual({ option: "approval-required" });
  });

  it("falls back to the lowest listed level when nothing lower exists", () => {
    const muse = [
      accessGroup(["auto-accept-edits"], {
        "auto-accept-edits:default": "auto-accept-edits",
        "full-access:default": "auto-accept-edits",
      }),
    ];
    const result = effectiveDefaultSelection({ groups: muse, defaultAccess: "approval-required" });
    expect(result).toEqual({
      selection: { access: { option: "auto-accept-edits" } },
      matchesDefault: false,
      overrideIgnored: false,
    });
  });
});

describe("provider default modes", () => {
  const groups = [planGroup, accessGroup(["approval-required", "full-access"], fullLegacy)];

  it("applies the bigbud-wide default unchanged without published groups", () => {
    expect(providerDefaultModes({ groups: undefined, defaultAccess: "auto-accept-edits" })).toEqual(
      { runtimeMode: "auto-accept-edits", interactionMode: "default" },
    );
  });

  it("derives from a saved override stored as entries", () => {
    const entries = defaultEntriesFromSelection({
      mode: { option: "default" },
      access: { option: "approval-required" },
    });
    expect(selectionFromDefaultEntries(entries)).toEqual({
      mode: { option: "default" },
      access: { option: "approval-required" },
    });
    expect(
      providerDefaultModes({ groups, defaultAccess: "full-access", overrideEntries: entries })
        .runtimeMode,
    ).toBe("approval-required");
  });

  it("treats null and empty overrides as 'use bigbud default'", () => {
    expect(selectionFromDefaultEntries(null)).toBeUndefined();
    expect(selectionFromDefaultEntries([])).toBeUndefined();
    expect(
      providerDefaultModes({ groups, defaultAccess: "full-access", overrideEntries: null })
        .runtimeMode,
    ).toBe("full-access");
  });
});

it("starts oh-my-pi natively unless a valid provider override was saved", () => {
  const input = {
    provider: "ohMyPi",
    defaultAccess: "approval-required",
    groups: [
      {
        ...accessGroup([], fullLegacy),
        options: [
          option("approval-required", "approval-required"),
          option("full-access", "full-access"),
          option("native", "full-access", { isDefault: true }),
        ],
      },
    ],
  } as const;
  expect(providerDefaultModes(input)).toEqual({
    runtimeMode: "full-access",
    interactionMode: "default",
    selection: { access: { option: "native" } },
  });
  expect(providerDefaultModes({ ...input, groups: undefined })).toEqual({
    runtimeMode: "full-access",
    selection: { mode: { option: "chat" }, permissions: { option: "native" } },
    interactionMode: "default",
  });
  expect(
    providerDefaultModes({
      ...input,
      overrideEntries: [{ group: "access", option: "approval-required" }],
    }).runtimeMode,
  ).toBe("approval-required");
  expect(providerDefaultModes({ ...input, provider: "pi" }).runtimeMode).toBe("approval-required");
});
