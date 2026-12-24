import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useComposerDraftStore } from "~/stores/composer/composer.store";
import { useProviderModeDraftStore } from "~/stores/composer/providerModeDraft.store";
import { persistThreadSettingsForNextTurn } from "./chat-view-runtime.persist";
import {
  draftAtServerAccess,
  modeChangeAltersAccess,
  pinnedAccessAwaitsSend,
  type ServerThreadModes,
} from "./chat-view-runtime.providerModes.access";

const mocks = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock("~/rpc/nativeApi", () => ({ readNativeApi: () => ({}) }));
vi.mock("~/lib/orchestrationCommandRecovery", () => ({
  dispatchCommandWithOutcomeRecovery: mocks.dispatch,
}));

const option = (
  id: string,
  grants: "approval-required" | "auto-accept-edits" | "full-access",
  extra: Partial<ServerProviderModeGroup["options"][number]> = {},
) => ({ id, label: id, grantsAccess: grants, requiresAccess: grants, ...extra });

/** Claude-like: one access-carrying list where Plan overlays the access option. */
const groups: ReadonlyArray<ServerProviderModeGroup> = [
  {
    id: "mode",
    label: "Mode",
    origin: "native",
    source: "seed",
    apply: "in-session",
    carriesAccess: true,
    options: [
      option("default", "approval-required", { isDefault: true }),
      option("plan", "approval-required", { interaction: "plan" }),
      option("bypassPermissions", "full-access"),
    ],
    legacySelection: {
      "approval-required:default": "default",
      "approval-required:plan": "plan",
      "full-access:default": "bypassPermissions",
      "full-access:plan": "plan",
    },
  },
];

const threadId = ThreadId.make("child");
const provider = "claudeAgent";
const server = (level: "full-access" | "approval-required") =>
  ({
    modelSelection: { provider, model: "claude-sonnet-4-6" },
    runtimeMode: level,
    interactionMode: "default",
    providerModeSelection: {
      mode: { option: level === "full-access" ? "bypassPermissions" : "default" },
    },
  }) satisfies ServerThreadModes;
const planToggle = {
  selection: { mode: { option: "plan", base: "bypassPermissions" } },
  runtimeMode: "full-access",
  interactionMode: "plan",
} as const;

beforeEach(() => {
  mocks.dispatch.mockReset();
  mocks.dispatch.mockResolvedValue(undefined);
  useProviderModeDraftStore.getState().setDraft(threadId, null);
  useComposerDraftStore.getState().setRuntimeMode(threadId, null);
});

describe("composer mode drafts and a child's followed access", () => {
  it("says a following child's pinned level waits for the next send", () => {
    const child = { runtimeMode: "full-access" as const };
    expect(pinnedAccessAwaitsSend(child, "approval-required")).toBe(true);
    expect(pinnedAccessAwaitsSend(child, "full-access")).toBe(false);
    expect(pinnedAccessAwaitsSend(child, null)).toBe(false);
    expect(
      pinnedAccessAwaitsSend({ ...child, accessFollowsParent: false }, "approval-required"),
    ).toBe(false);
  });

  it("tells a Plan toggle from an access change", () => {
    expect(modeChangeAltersAccess(groups, server("full-access"), planToggle)).toBe(false);
    expect(
      modeChangeAltersAccess(groups, server("full-access"), {
        selection: { mode: { option: "default" } },
        runtimeMode: "approval-required",
      }),
    ).toBe(true);
  });

  it("sends the parent's level after a busy Plan toggle and a parent sync", async () => {
    // While the child works, the Plan toggle becomes a draft that does not pin access.
    const draft = { provider, ...planToggle };
    useProviderModeDraftStore.getState().setDraft(threadId, draft);
    // The parent lowers its access and the server syncs the child.
    const synced = server("approval-required");
    const rebased = draftAtServerAccess(groups, draft, synced);
    expect(rebased).toEqual({
      provider,
      selection: { mode: { option: "plan", base: "default" } },
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
    useProviderModeDraftStore.getState().setDraft(threadId, rebased!);
    expect(draftAtServerAccess(groups, rebased!, synced)).toBeUndefined();

    await persistThreadSettingsForNextTurn({
      threadId,
      createdAt: "2026-12-22T08:00:00.000Z",
      runtimeMode: synced.runtimeMode,
      interactionMode: "plan",
      serverThread: synced,
    });
    const commands = mocks.dispatch.mock.calls.map(([, command]) => command);
    expect(commands).toEqual([
      expect.objectContaining({
        type: "thread.provider-modes.set",
        selection: { mode: { option: "plan", base: "default" } },
      }),
    ]);
    expect(commands.some((command) => command.type === "thread.runtime-mode.set")).toBe(false);
  });

  it("stops pinning an access change once it was sent", async () => {
    useComposerDraftStore.getState().setRuntimeMode(threadId, "approval-required");
    await persistThreadSettingsForNextTurn({
      threadId,
      createdAt: "2026-12-22T08:00:00.000Z",
      runtimeMode: "approval-required",
      interactionMode: "default",
      serverThread: server("full-access"),
    });
    expect(mocks.dispatch.mock.calls.map(([, command]) => command.type)).toEqual([
      "thread.runtime-mode.set",
    ]);
    expect(useComposerDraftStore.getState().draftsByThreadId[threadId]?.runtimeMode ?? null).toBe(
      null,
    );
  });
});
