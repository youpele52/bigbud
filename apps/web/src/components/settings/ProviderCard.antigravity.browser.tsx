import "../../index.css";
import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";
import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/settings";
import { page } from "vitest/browser";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { ANTIGRAVITY_SIGN_IN_INSTRUCTION } from "../chat/provider/antigravityProviderCopy";
import { ProviderCard } from "./ProviderCard";
import { buildProviderCards } from "./ProvidersSettingsSection.logic";

const noop = () => {};

const signedOut: ServerProvider = {
  provider: "antigravity",
  enabled: true,
  installed: true,
  version: "1.6.1",
  status: "error",
  auth: { status: "unauthenticated" },
  checkedAt: "2026-12-21T00:00:00.000Z",
  initialProbeComplete: true,
  models: [],
  slashCommands: [],
  skills: [],
};

it("shows the sign-in instruction, the agy path and the setup guide link", async () => {
  const card = buildProviderCards({
    settings: DEFAULT_UNIFIED_SETTINGS,
    serverProviders: [signedOut],
  }).find((value) => value.provider === "antigravity")!;
  const setupGuide = vi.fn();
  const screen = await render(
    <ProviderCard
      card={card}
      isOpen
      codexHomePath=""
      customModelInput=""
      customModelError={null}
      modelListRef={{ current: null }}
      onToggleOpen={noop}
      onOpenChange={noop}
      onResetProvider={noop}
      onToggleEnabled={noop}
      onBinaryPathChange={noop}
      onConfigPathChange={noop}
      onOpenSetupGuide={setupGuide}
      onHomePathChange={noop}
      onCustomModelInputChange={noop}
      onAddCustomModel={noop}
      onRemoveCustomModel={noop}
    />,
  );
  try {
    await expect.element(page.getByRole("heading", { name: "Antigravity" })).toBeInTheDocument();
    await expect
      .element(page.getByText(`Not authenticated - ${ANTIGRAVITY_SIGN_IN_INSTRUCTION}`))
      .toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: /Antigravity binary path/ }))
      .toHaveValue("agy");
    await expect.element(page.getByText(/private bigbud profile/)).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: /custom-model/ }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Antigravity setup guide" }).click();
    expect(setupGuide).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});
