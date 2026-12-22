import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { describe, expect, it } from "vitest";

import {
  accessFollowsParentFor,
  accessSelectionChanged,
  isLiveThread,
  withAccessEntriesOf,
} from "./threadAccess";

const option = (
  id: string,
  grants: "approval-required" | "auto-accept-edits" | "full-access",
  extra: Partial<ServerProviderModeGroup["options"][number]> = {},
) => ({ id, label: id, grantsAccess: grants, requiresAccess: grants, ...extra });

/** Claude-like single list where plan is an overlay on the access option. */
const claude: ReadonlyArray<ServerProviderModeGroup> = [
  {
    id: "mode",
    label: "Mode",
    origin: "native",
    source: "seed",
    apply: "in-session",
    carriesAccess: true,
    options: [
      option("default", "approval-required", { isDefault: true }),
      option("acceptEdits", "auto-accept-edits"),
      option("plan", "approval-required", { interaction: "plan" }),
      option("bypassPermissions", "full-access"),
    ],
    legacySelection: {
      "approval-required:default": "default",
      "auto-accept-edits:default": "acceptEdits",
      "full-access:default": "bypassPermissions",
      "approval-required:plan": "plan",
    },
  },
  {
    id: "effort",
    label: "Effort",
    origin: "native",
    source: "seed",
    apply: "next-turn",
    carriesAccess: false,
    options: [option("low", "approval-required"), option("high", "approval-required")],
    legacySelection: { "approval-required:default": "low", "full-access:default": "low" },
  },
];

describe("threadAccess", () => {
  it("maps an access source to the follow flag and leaves older events alone", () => {
    expect(accessFollowsParentFor("user")).toEqual({ accessFollowsParent: false });
    expect(accessFollowsParentFor("parent")).toEqual({ accessFollowsParent: true });
    expect(accessFollowsParentFor(undefined)).toEqual({});
  });

  it("treats deleted and deleting threads as gone", () => {
    expect(isLiveThread({ deletedAt: null })).toBe(true);
    expect(isLiveThread({ deletedAt: null, deletingAt: "2026-12-22T00:00:00.000Z" })).toBe(false);
    expect(isLiveThread({ deletedAt: "2026-12-22T00:00:00.000Z" })).toBe(false);
    expect(isLiveThread(undefined)).toBe(false);
  });

  it("ignores a plan overlay and non-access groups when comparing access", () => {
    const before = { mode: { option: "acceptEdits" }, effort: { option: "low" } };
    expect(
      accessSelectionChanged(claude, before, {
        mode: { option: "plan", base: "acceptEdits" },
        effort: { option: "high" },
      }),
    ).toBe(false);
    expect(accessSelectionChanged(claude, before, { mode: { option: "default" } })).toBe(true);
  });

  it("reads a stored plan entry without a base at the thread's level", () => {
    const stored = { mode: { option: "plan" } };
    // Without the level the bare plan option looks like an access change.
    expect(accessSelectionChanged(claude, stored, { mode: { option: "default" } })).toBe(true);
    expect(
      accessSelectionChanged(
        claude,
        stored,
        { mode: { option: "default" } },
        { before: "approval-required" },
      ),
    ).toBe(false);
  });

  it("copies only access entries and keeps the target's plan overlay", () => {
    expect(
      withAccessEntriesOf(
        claude,
        { mode: { option: "plan", base: "default" }, effort: { option: "high" } },
        { mode: { option: "bypassPermissions" }, effort: { option: "low" } },
      ),
    ).toEqual({ mode: { option: "plan", base: "bypassPermissions" }, effort: { option: "high" } });
    expect(
      withAccessEntriesOf(
        claude,
        { mode: { option: "default" } },
        { mode: { option: "plan", base: "acceptEdits" } },
      ),
    ).toEqual({ mode: { option: "acceptEdits" } });
  });
});
