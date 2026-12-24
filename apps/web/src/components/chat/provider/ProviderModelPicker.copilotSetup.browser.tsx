import "../../../index.css";
import type { CopilotRuntimeState } from "@bigbud/contracts/server/copilotRuntime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Menu, MenuPopup, MenuTrigger } from "../../ui/menu";
import { COPILOT_SETUP_EVENT } from "../../../hooks/useCopilotRuntime";
import { parseExpandedProvidersSearch } from "../../../routes/-settings.providers.search";
import { CopilotSetupMenuItem } from "./ProviderModelPicker.copilotSetup";

const mocks = vi.hoisted(() => ({ state: null as CopilotRuntimeState | null }));
vi.mock("../../../rpc/nativeApi", () => ({
  ensureNativeApi: () => ({ server: { copilotRuntime: async () => mocks.state } }),
}));

const runtime = (input: Partial<CopilotRuntimeState>): CopilotRuntimeState => ({
  available: true,
  source: "existing",
  path: "/usr/local/bin/copilot",
  version: "1.0.113",
  installedSizeBytes: null,
  managed: [],
  activeLeases: 0,
  onboarding: false,
  pinnedVersion: "1.0.105",
  job: null,
  error: null,
  diagnostic: null,
  ...input,
});

async function mountMenu(missing: boolean, withSettingsRoute = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({
    component: () => (
      <Menu>
        <MenuTrigger>Providers</MenuTrigger>
        <MenuPopup>
          <CopilotSetupMenuItem missing={missing} fallback={<p>Copilot unavailable</p>} />
        </MenuPopup>
      </Menu>
    ),
  });
  const index = createRoute({ getParentRoute: () => root, path: "/" });
  const providers = createRoute({
    getParentRoute: () => root,
    path: "/settings/providers",
    validateSearch: (search: unknown) => ({ providers: parseExpandedProvidersSearch(search) }),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren(withSettingsRoute ? [index, providers] : [index]),
  });
  await router.load();
  const screen = await render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await page.getByRole("button", { name: "Providers" }).click();
  return { router, client, screen };
}

const setupRequests = vi.fn();
let mounted: Awaited<ReturnType<typeof mountMenu>> | null = null;
beforeEach(() => {
  setupRequests.mockReset();
  window.addEventListener(COPILOT_SETUP_EVENT, setupRequests);
});
afterEach(async () => {
  window.removeEventListener(COPILOT_SETUP_EVENT, setupRequests);
  await mounted?.screen.unmount();
  mounted?.client.clear();
  mounted = null;
});

describe("CopilotSetupMenuItem", () => {
  it("labels an incompatible runtime Fix Copilot setup and opens Copilot provider settings", async () => {
    mocks.state = runtime({ compatibility: "incompatible" });
    mounted = await mountMenu(false);

    await page.getByRole("menuitem", { name: "Fix Copilot setup" }).click();

    await expect.poll(() => mounted!.router.state.location.pathname).toBe("/settings/providers");
    expect(mounted.router.state.location.search).toEqual({ providers: ["copilot"] });
    expect(setupRequests).not.toHaveBeenCalled();
  });

  it("explains where to fix an incompatible runtime when no settings route exists", async () => {
    mocks.state = runtime({ compatibility: "incompatible" });
    mounted = await mountMenu(false, false);

    await expect
      .element(page.getByText("Update GitHub Copilot in desktop or web Providers settings."))
      .toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: "Fix Copilot setup" }))
      .not.toBeInTheDocument();
  });

  it("keeps the missing runtime on the setup prompt without navigating", async () => {
    mocks.state = runtime({ available: false, source: "missing", path: null, version: null });
    mounted = await mountMenu(true);

    await page.getByRole("menuitem", { name: "Set up GitHub Copilot" }).click();

    expect(setupRequests).toHaveBeenCalledTimes(1);
    expect(mounted.router.state.location.pathname).toBe("/");
  });

  it("falls back to the unavailable entry for an installed, compatible runtime", async () => {
    mocks.state = runtime({ compatibility: "compatible" });
    mounted = await mountMenu(false);

    await expect.element(page.getByText("Copilot unavailable")).toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: /Copilot setup/ }))
      .not.toBeInTheDocument();
  });
});
