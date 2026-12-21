import { describe, expect, it } from "vitest";

import { legacyModeSelectionResetFor, providerModeSelectionsEqual } from "./providerModes";

const stored = { access: { option: "full-access" }, mode: { option: "plan" } };

describe("legacyModeSelectionResetFor", () => {
  const current = {
    providerModeSelection: stored,
    runtimeMode: "full-access" as const,
    interactionMode: "plan" as const,
  };

  it("clears a stored selection when a legacy value actually changes", () => {
    expect(legacyModeSelectionResetFor(current, { runtimeMode: "approval-required" })).toEqual({
      providerModeSelection: null,
    });
    expect(legacyModeSelectionResetFor(current, { interactionMode: "default" })).toEqual({
      providerModeSelection: null,
    });
  });

  it("keeps the selection when the legacy value is unchanged or nothing is stored", () => {
    expect(legacyModeSelectionResetFor(current, { runtimeMode: "full-access" })).toEqual({});
    expect(
      legacyModeSelectionResetFor(
        { ...current, providerModeSelection: null },
        { runtimeMode: "approval-required" },
      ),
    ).toEqual({});
    expect(legacyModeSelectionResetFor(undefined, { runtimeMode: "full-access" })).toEqual({});
  });
});

describe("providerModeSelectionsEqual", () => {
  it("compares options and plan bases per group", () => {
    expect(providerModeSelectionsEqual(stored, { ...stored })).toBe(true);
    expect(
      providerModeSelectionsEqual(stored, { ...stored, mode: { option: "plan", base: "x" } }),
    ).toBe(false);
    expect(providerModeSelectionsEqual(stored, { access: { option: "full-access" } })).toBe(false);
  });

  it("treats null, undefined and empty as equal", () => {
    expect(providerModeSelectionsEqual(null, undefined)).toBe(true);
    expect(providerModeSelectionsEqual({}, null)).toBe(true);
    expect(providerModeSelectionsEqual(stored, null)).toBe(false);
  });
});
