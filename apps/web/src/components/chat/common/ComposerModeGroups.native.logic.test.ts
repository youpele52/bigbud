import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { describe, expect, it } from "vitest";

import { displayedModeSelection, selectionNeedsNativeCommand } from "./ComposerModeGroups.logic";

const option = (
  id: string,
  grants: "approval-required" | "auto-accept-edits" | "full-access",
  extra: Record<string, unknown> = {},
) => ({ id, label: id, grantsAccess: grants, requiresAccess: grants, ...extra });

/** A Devin-like native list: `ask` and `smart` both grant Supervised, only `ask` maps back. */
const nativeGroup: ServerProviderModeGroup = {
  id: "mode",
  label: "Mode",
  origin: "native",
  source: "live",
  apply: "next-turn",
  carriesAccess: true,
  options: [
    option("ask", "approval-required", { isDefault: true }),
    option("smart", "approval-required"),
    option("bypass", "full-access"),
  ],
  legacySelection: {
    "approval-required:default": "ask",
    "full-access:default": "bypass",
  },
};

describe("native selections the legacy values cannot express", () => {
  it("needs a native command only for options the legacy translation does not pick", () => {
    expect(selectionNeedsNativeCommand([nativeGroup], { mode: { option: "smart" } })).toBe(true);
    expect(selectionNeedsNativeCommand([nativeGroup], { mode: { option: "ask" } })).toBe(false);
    expect(selectionNeedsNativeCommand([nativeGroup], { mode: { option: "bypass" } })).toBe(false);
  });

  it("shows a stored selection while it matches the legacy values", () => {
    const stored = { mode: { option: "smart" } };
    expect(displayedModeSelection([nativeGroup], stored, "approval-required", "default")).toEqual(
      stored,
    );
    expect(displayedModeSelection([nativeGroup], stored, "full-access", "default")).toEqual({
      mode: { option: "bypass" },
    });
    expect(
      displayedModeSelection(
        [nativeGroup],
        { mode: { option: "gone" } },
        "approval-required",
        "default",
      ),
    ).toEqual({ mode: { option: "ask" } });
  });
});
