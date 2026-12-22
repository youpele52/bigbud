import { describe, expect, it } from "vitest";

import { seedAccessGroups } from "./threadAccess.groups.ts";
import {
  childAccessDiffers,
  childAccessSelection,
  newChildThreadModes,
  type ThreadAccessState,
} from "./threadAccess.logic.ts";

const claude = seedAccessGroups("claudeAgent");
const codex = seedAccessGroups("codex");
const muse = seedAccessGroups("muse");

const state = (overrides: Partial<ThreadAccessState> & Pick<ThreadAccessState, "provider">) =>
  ({
    runtimeMode: "approval-required",
    interactionMode: "default",
    providerModeSelection: null,
    ...overrides,
  }) satisfies ThreadAccessState;

describe("childAccessSelection", () => {
  it("copies the parent's access option on the same provider and keeps the child's plan", () => {
    const parent = state({
      provider: "claudeAgent",
      runtimeMode: "full-access",
      providerModeSelection: { mode: { option: "bypassPermissions" } },
    });
    const planningChild = state({
      provider: "claudeAgent",
      interactionMode: "plan",
      providerModeSelection: { mode: { option: "plan", base: "default" } },
    });
    expect(childAccessSelection(parent, planningChild, claude)).toEqual({
      runtimeMode: "full-access",
      selection: { mode: { option: "plan", base: "bypassPermissions" } },
    });
  });

  it("uses a planning parent's base, never its plan option", () => {
    const parent = state({
      provider: "claudeAgent",
      runtimeMode: "auto-accept-edits",
      interactionMode: "plan",
      providerModeSelection: { mode: { option: "plan", base: "auto" } },
    });
    const child = state({ provider: "claudeAgent" });
    expect(childAccessSelection(parent, child, claude)).toEqual({
      runtimeMode: "auto-accept-edits",
      selection: { mode: { option: "auto" } },
    });
  });

  it("maps the parent's level on another provider and keeps the child's Chat/Plan", () => {
    const parent = state({
      provider: "claudeAgent",
      runtimeMode: "full-access",
      providerModeSelection: { mode: { option: "bypassPermissions" } },
    });
    const child = state({
      provider: "codex",
      interactionMode: "plan",
      providerModeSelection: { mode: { option: "plan" }, permissions: { option: ":read-only" } },
    });
    expect(childAccessSelection(parent, child, codex)).toEqual({
      runtimeMode: "full-access",
      selection: { mode: { option: "plan" }, permissions: { option: ":danger-full-access" } },
    });
  });

  it("returns only the level for a provider without groups", () => {
    const parent = state({ provider: "codex", runtimeMode: "auto-accept-edits" });
    expect(childAccessSelection(parent, state({ provider: "legacy" }), [])).toEqual({
      runtimeMode: "auto-accept-edits",
      selection: null,
    });
  });

  it("refuses a level the child's provider cannot run", () => {
    const parent = state({ provider: "codex", runtimeMode: "approval-required" });
    const child = state({
      provider: "muse",
      runtimeMode: "auto-accept-edits",
      providerModeSelection: { permissions: { option: ":ask-me" } },
    });
    expect(childAccessSelection(parent, child, muse)).toBeUndefined();
  });

  it("reports no difference once the child already matches", () => {
    const child = state({
      provider: "codex",
      runtimeMode: "full-access",
      providerModeSelection: {
        mode: { option: "default" },
        permissions: { option: ":danger-full-access" },
      },
    });
    const next = childAccessSelection(
      state({ provider: "codex", runtimeMode: "full-access" }),
      child,
      codex,
    );
    expect(next && childAccessDiffers(codex, child, next)).toBe(false);
  });
});

describe("newChildThreadModes", () => {
  it("starts at the provider's default Chat/Plan with the parent's access", () => {
    const parent = state({
      provider: "codex",
      runtimeMode: "approval-required",
      interactionMode: "plan",
      providerModeSelection: { mode: { option: "plan" }, permissions: { option: ":read-only" } },
    });
    expect(newChildThreadModes({ parent, childProvider: "codex", groups: codex })).toEqual({
      runtimeMode: "approval-required",
      interactionMode: "default",
      providerModeSelection: { mode: { option: "default" }, permissions: { option: ":read-only" } },
    });
    expect(newChildThreadModes({ parent, childProvider: "claudeAgent", groups: claude })).toEqual({
      runtimeMode: "approval-required",
      interactionMode: "default",
      providerModeSelection: { mode: { option: "default" } },
    });
  });

  it("falls back to the parent's level when the provider publishes no groups", () => {
    const parent = state({
      provider: "codex",
      runtimeMode: "full-access",
      interactionMode: "plan",
    });
    expect(newChildThreadModes({ parent, childProvider: "legacy", groups: [] })).toEqual({
      runtimeMode: "full-access",
      interactionMode: "default",
    });
  });
});
