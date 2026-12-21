import "../../../index.css";

import type { ProviderInteractionMode, RuntimeMode } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { page } from "vitest/browser";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";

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

async function mount(input: {
  groups: ReadonlyArray<ServerProviderModeGroup>;
  runtimeMode: RuntimeMode;
  interactionMode?: ProviderInteractionMode;
}) {
  const onRuntimeModeChange = vi.fn();
  const onToggleInteractionMode = vi.fn();
  const screen = await render(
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
    />,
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
});
