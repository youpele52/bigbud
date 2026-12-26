import "../../index.css";

import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { page } from "vitest/browser";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  groups: [] as Array<unknown>,
  defaults: {} as Record<string, unknown>,
}));
vi.mock("../../rpc/serverState", () => ({
  useServerProviders: () => [{ provider: "claudeAgent", modeGroups: mocks.groups }],
}));
vi.mock("../../hooks/useSettings", () => ({
  updateServerSettings: mocks.update,
  useSettings: (select: (settings: unknown) => unknown) =>
    select({ defaultAgentAccess: "full-access", providerModeDefaults: mocks.defaults }),
}));

import { ProviderDefaultAccessSettings } from "./ProviderCard.defaultAccess";

const option = (id: string, label: string, access: "approval-required" | "full-access") => ({
  id,
  label,
  grantsAccess: access,
  requiresAccess: access,
});
const claude: ServerProviderModeGroup = {
  id: "mode",
  label: "Permissions",
  origin: "native",
  source: "seed",
  apply: "in-session",
  carriesAccess: true,
  separatePlan: true,
  options: [
    option("default", "Ask before edits", "approval-required"),
    option("bypassPermissions", "Bypass permissions", "full-access"),
    { ...option("plan", "Plan", "approval-required"), interaction: "plan" },
  ],
  legacySelection: {
    "approval-required:default": "default",
    "full-access:default": "bypassPermissions",
  },
};

beforeEach(() => {
  mocks.update.mockReset();
  mocks.groups = [claude];
});

it("keeps a saved Plan default while its permission changes", async () => {
  mocks.defaults = {
    claudeAgent: [{ group: "mode", option: "plan", base: "bypassPermissions" }],
  };
  await render(<ProviderDefaultAccessSettings provider="claudeAgent" />);
  await expect
    .element(page.getByRole("combobox", { name: "Mode default for new chats" }))
    .toHaveTextContent("Plan");
  const permissions = page.getByRole("combobox", { name: "Permissions default for new chats" });
  await expect.element(permissions).toHaveTextContent("Bypass permissions");
  await permissions.click();
  await page.getByRole("option", { name: "Ask before edits" }).click();
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
    providerModeDefaults: { claudeAgent: [{ group: "mode", option: "plan", base: "default" }] },
  });
});

it("turns a Plan default off without resetting the saved permission", async () => {
  mocks.defaults = { claudeAgent: [{ group: "mode", option: "plan", base: "default" }] };
  await render(<ProviderDefaultAccessSettings provider="claudeAgent" />);
  await page.getByRole("combobox", { name: "Mode default for new chats" }).click();
  await expect.element(page.getByRole("option", { name: "Plan" })).toBeVisible();
  expect(page.getByRole("option", { name: "Use bigbud default" }).elements()).toHaveLength(0);
  await page.getByRole("option", { name: "Default", exact: true }).click();
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
    providerModeDefaults: { claudeAgent: [{ group: "mode", option: "default" }] },
  });
});
