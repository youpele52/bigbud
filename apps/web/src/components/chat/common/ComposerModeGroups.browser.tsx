import "../../../index.css";

import { ThreadId, type ProviderInteractionMode, type RuntimeMode } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import type { ReactNode } from "react";
import { page } from "vitest/browser";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const dispatchMock = vi.hoisted(() =>
  vi.fn(async (_api: unknown, _command: unknown) => ({ sequence: 1 })),
);
vi.mock("~/rpc/nativeApi", () => ({ readNativeApi: () => ({ orchestration: {} }) }));
vi.mock("~/lib/orchestrationCommandRecovery", () => ({
  dispatchCommandWithOutcomeRecovery: dispatchMock,
}));

import { toastManager } from "../../ui/toast";
import { useComposerAccessFollow } from "../view/chat-view/ChatViewComposerFooterLeading.accessFollow";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { ComposerAccessFollowContext } from "./ComposerAccessFollowParent.context";

const legacy = (map: (runtime: RuntimeMode, interaction: ProviderInteractionMode) => string) => {
  const result: Record<string, string> = {};
  for (const runtime of ["approval-required", "auto-accept-edits", "full-access"] as const) {
    for (const interaction of ["default", "plan"] as const) {
      result[`${runtime}:${interaction}`] = map(runtime, interaction);
    }
  }
  return result;
};

const modeGroup: ServerProviderModeGroup = {
  id: "mode",
  label: "Mode",
  origin: "native",
  source: "seed",
  apply: "next-turn",
  carriesAccess: false,
  options: [
    {
      id: "default",
      label: "Chat",
      isDefault: true,
      grantsAccess: "approval-required",
      requiresAccess: "approval-required",
    },
    {
      id: "plan",
      label: "Plan",
      grantsAccess: "approval-required",
      requiresAccess: "approval-required",
      interaction: "plan",
    },
  ],
  legacySelection: legacy((_runtime, interaction) => interaction),
};

/** Copilot-like seed: two levels, Auto-accept edits runs as Supervised. */
const copilotAccess: ServerProviderModeGroup = {
  id: "access",
  label: "Access",
  origin: "bigbud",
  source: "seed",
  apply: "restart-session",
  carriesAccess: true,
  options: [
    {
      id: "approval-required",
      label: "Supervised",
      grantsAccess: "approval-required",
      requiresAccess: "approval-required",
    },
    {
      id: "full-access",
      label: "Full access",
      grantsAccess: "full-access",
      requiresAccess: "full-access",
    },
  ],
  legacySelection: legacy((runtime) =>
    runtime === "full-access" ? "full-access" : "approval-required",
  ),
};

type AccessFollowThread = Parameters<typeof useComposerAccessFollow>[0];

/** Provides the parent-access row the way the chat view does, from a server thread. */
function AccessFollowHarness(props: {
  thread: AccessFollowThread;
  pinnedRuntimeMode?: RuntimeMode | undefined;
  children: ReactNode;
}) {
  const value = useComposerAccessFollow(props.thread, props.pinnedRuntimeMode);
  return (
    <ComposerAccessFollowContext.Provider value={value}>
      {props.children}
    </ComposerAccessFollowContext.Provider>
  );
}

async function mount(input: {
  groups: ReadonlyArray<ServerProviderModeGroup>;
  runtimeMode: RuntimeMode;
  interactionMode?: ProviderInteractionMode;
  thread?: AccessFollowThread;
  pinnedRuntimeMode?: RuntimeMode;
}) {
  const onRuntimeModeChange = vi.fn();
  const onToggleInteractionMode = vi.fn();
  const screen = await render(
    <AccessFollowHarness thread={input.thread} pinnedRuntimeMode={input.pinnedRuntimeMode}>
      <CompactComposerControlsMenu
        interactionMode={input.interactionMode ?? "default"}
        planCardOpen={false}
        planCardLabel="Tasks"
        runtimeMode={input.runtimeMode}
        modeGroups={input.groups}
        onOpenOrchestra={vi.fn()}
        onToggleInteractionMode={onToggleInteractionMode}
        onTogglePlanCard={vi.fn()}
        onRuntimeModeChange={onRuntimeModeChange}
      />
    </AccessFollowHarness>,
  );
  await page.getByRole("button", { name: "More composer controls" }).click();
  return { screen, onRuntimeModeChange, onToggleInteractionMode };
}

describe("composer mode groups", () => {
  it("lists only the levels a provider runs, without a Mode list where Plan does nothing", async () => {
    const { screen, onRuntimeModeChange } = await mount({
      groups: [copilotAccess],
      runtimeMode: "auto-accept-edits",
    });
    try {
      await expect.element(page.getByRole("menuitemradio", { name: "Supervised" })).toBeVisible();
      await expect
        .element(page.getByRole("menuitemradio", { name: "Supervised" }))
        .toHaveAttribute("aria-checked", "true");
      expect(document.body.textContent).not.toContain("Auto-accept edits");
      expect(page.getByRole("menuitemradio", { name: "Plan" }).elements()).toHaveLength(0);
      await page.getByRole("menuitemradio", { name: "Full access" }).click();
      expect(onRuntimeModeChange).toHaveBeenCalledWith("full-access");
    } finally {
      await screen.unmount();
    }
  });

  it("switches plan through the published Mode list", async () => {
    const { screen, onRuntimeModeChange, onToggleInteractionMode } = await mount({
      groups: [modeGroup, copilotAccess],
      runtimeMode: "full-access",
    });
    try {
      await expect
        .element(page.getByRole("menuitemradio", { name: "Chat" }))
        .toHaveAttribute("aria-checked", "true");
      await page.getByRole("menuitemradio", { name: "Plan" }).click();
      expect(onToggleInteractionMode).toHaveBeenCalledTimes(1);
      expect(onRuntimeModeChange).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it("shows Claude's plan as its own Mode list and keeps the permission checked", async () => {
    const claude: ServerProviderModeGroup = {
      ...copilotAccess,
      id: "mode",
      label: "Permissions",
      separatePlan: true,
      options: [...copilotAccess.options, modeGroup.options[1]!],
      legacySelection: legacy((runtime, interaction) =>
        interaction === "plan"
          ? "plan"
          : runtime === "full-access"
            ? "full-access"
            : "approval-required",
      ),
    };
    const { screen, onRuntimeModeChange, onToggleInteractionMode } = await mount({
      groups: [claude],
      runtimeMode: "full-access",
      interactionMode: "plan",
    });
    try {
      await expect.element(page.getByText("Mode", { exact: true })).toBeVisible();
      await expect.element(page.getByText("Permissions", { exact: true })).toBeVisible();
      for (const name of ["Plan", "Full access"])
        await expect
          .element(page.getByRole("menuitemradio", { name }))
          .toHaveAttribute("aria-checked", "true");
      await page.getByRole("menuitemradio", { name: "Supervised" }).click();
      expect(onRuntimeModeChange).toHaveBeenCalledWith("approval-required");
      expect(onToggleInteractionMode).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  describe("child access", () => {
    const parentThread = { threadId: ThreadId.make("parent-1"), title: "Parent" };
    const childThread = (accessFollowsParent?: boolean): AccessFollowThread => ({
      id: ThreadId.make("child-1"),
      runtimeMode: "full-access",
      parentThread,
      ...(accessFollowsParent !== undefined ? { accessFollowsParent } : {}),
    });

    it("shows nothing for a thread without a parent", async () => {
      const { screen } = await mount({
        groups: [modeGroup, copilotAccess],
        runtimeMode: "full-access",
        thread: { id: ThreadId.make("thread-1"), runtimeMode: "full-access" },
      });
      try {
        await expect
          .element(page.getByRole("menuitemradio", { name: "Full access" }))
          .toBeVisible();
        expect(document.body.textContent).not.toContain("Follows parent");
        expect(document.body.textContent).not.toContain("Set by you");
        expect(page.getByRole("menuitem", { name: "Follow parent" }).elements()).toHaveLength(0);
      } finally {
        await screen.unmount();
      }
    });

    it("says a following child follows its parent, under the access list only", async () => {
      const { screen } = await mount({
        groups: [modeGroup, copilotAccess],
        runtimeMode: "full-access",
        thread: childThread(),
      });
      try {
        const label = page.getByText("Follows parent", { exact: true });
        await expect.element(label).toBeVisible();
        expect(label.elements()).toHaveLength(1);
        expect(label.element().className).toContain("text-xs");
        expect(label.element().className).toContain("text-muted-foreground");
        expect(page.getByRole("menuitem", { name: "Follow parent" }).elements()).toHaveLength(0);
        expect(document.body.textContent).not.toContain("Applies on your next send");
      } finally {
        await screen.unmount();
      }
    });

    it("says a level chosen while the child is busy applies on the next send", async () => {
      const { screen } = await mount({
        groups: [modeGroup, copilotAccess],
        runtimeMode: "approval-required",
        thread: childThread(),
        pinnedRuntimeMode: "approval-required",
      });
      try {
        await expect.element(page.getByText("Follows parent", { exact: true })).toBeVisible();
        const hint = page.getByText("Applies on your next send", { exact: true });
        await expect.element(hint).toBeVisible();
        expect(hint.element().className).toContain("text-xs");
        expect(hint.element().className).toContain("text-muted-foreground");
      } finally {
        await screen.unmount();
      }
    });

    it("offers Follow parent on a child set by hand and sends the command", async () => {
      dispatchMock.mockClear();
      const { screen } = await mount({
        groups: [copilotAccess],
        runtimeMode: "full-access",
        thread: childThread(false),
      });
      try {
        await expect.element(page.getByText("Set by you", { exact: true })).toBeVisible();
        expect(document.body.textContent).not.toContain("Follows parent");
        await page.getByRole("menuitem", { name: "Follow parent" }).click();
        expect(dispatchMock).toHaveBeenCalledTimes(1);
        expect(dispatchMock.mock.calls[0]?.[1]).toMatchObject({
          type: "thread.access.follow-parent",
          threadId: "child-1",
        });
      } finally {
        await screen.unmount();
      }
    });

    it("names Permissions when following the parent fails", async () => {
      const addToast = vi.spyOn(toastManager, "add").mockReturnValue("toast-1");
      dispatchMock.mockRejectedValueOnce(new Error("Server unavailable"));
      const { screen } = await mount({
        groups: [copilotAccess],
        runtimeMode: "full-access",
        thread: childThread(false),
      });
      try {
        await page.getByRole("menuitem", { name: "Follow parent" }).click();
        await vi.waitFor(() =>
          expect(addToast).toHaveBeenCalledWith({
            type: "warning",
            title: "Permissions did not follow the parent",
            description: "Server unavailable",
          }),
        );
      } finally {
        addToast.mockRestore();
        await screen.unmount();
      }
    });
  });
});
