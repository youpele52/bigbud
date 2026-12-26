import "../../index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

vi.mock("../../rpc/serverState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../rpc/serverState")>()),
  useServerKeybindings: () => [],
}));

import { WindowTitleBarControls } from "../layout/WindowTitleBarControls";
import { SidebarProvider } from "../ui/sidebar";
import { rememberSettingsPath, resetSettingsLastLocation } from "./settingsLastLocation";

beforeEach(() => page.viewport(1100, 700));
afterEach(() => resetSettingsLastLocation());

function Shell() {
  const { pathname } = useLocation();
  useEffect(() => rememberSettingsPath(pathname), [pathname]);
  return (
    <SidebarProvider>
      <Outlet />
      <p data-testid="path">{pathname}</p>
      <WindowTitleBarControls />
    </SidebarProvider>
  );
}

async function renderAt(path: string) {
  const root = createRootRoute({ component: Shell });
  const anyPage = createRoute({ getParentRoute: () => root, path: "$" });
  const router = createRouter({
    routeTree: root.addChildren([anyPage]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const screen = await render(<RouterProvider router={router as never} />);
  const open = (to: string) => router.navigate({ to: to as never, replace: true });
  return { screen, open, router };
}

it("retraces visited settings pages without adding to the window history", async () => {
  const { screen, open, router } = await renderAt("/settings/general");
  const back = screen.getByRole("button", { name: "Previous settings page" });
  const forward = screen.getByRole("button", { name: "Next settings page" });
  const path = screen.getByTestId("path");
  await expect.element(back).toBeDisabled();
  await expect.element(forward).toBeDisabled();

  await open("/settings/voice");
  await expect.element(path).toHaveTextContent("/settings/voice");
  await open("/settings/ai");
  await expect.element(path).toHaveTextContent("/settings/ai");

  await back.click();
  await expect.element(path).toHaveTextContent("/settings/voice");
  await back.click();
  await expect.element(path).toHaveTextContent("/settings/general");
  await expect.element(back).toBeDisabled();
  await forward.click();
  await expect.element(path).toHaveTextContent("/settings/voice");
  expect(router.history.length).toBe(1);
});

it("shows the sidebar toggle only outside Settings", async () => {
  const { screen, open } = await renderAt("/");
  const toggle = screen.getByRole("button", { name: "Toggle sidebar" });
  await expect.element(toggle).toBeVisible();
  await open("/settings/voice");
  await expect.element(screen.getByRole("button", { name: "Next settings page" })).toBeVisible();
  await expect.element(toggle).not.toBeInTheDocument();
  // A narrow window hides the page list, so the toggle is needed to reach it.
  await page.viewport(500, 700);
  await expect.element(toggle).toBeVisible();
});

it("keeps the toggle and the buttons side by side while the page list is hidden", async () => {
  const { screen, open } = await renderAt("/");
  await screen.getByRole("button", { name: "Toggle sidebar" }).click();
  await open("/settings/voice");
  const toggle = screen.getByRole("button", { name: "Toggle sidebar" });
  const back = screen.getByRole("button", { name: "Previous settings page" });
  await expect.element(back).toBeVisible();
  const toggleBox = toggle.element().getBoundingClientRect();
  const backBox = back.element().getBoundingClientRect();
  expect(backBox.left).toBeGreaterThanOrEqual(toggleBox.right);
  expect(backBox.top).toBe(toggleBox.top);
});
