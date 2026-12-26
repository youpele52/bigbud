import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_BINDINGS } from "../../models/keybindings/keybindings.models.test.helpers";

vi.mock("~/config/env", async () => {
  const actual = await vi.importActual<typeof import("~/config/env")>("~/config/env");
  return { ...actual, isElectron: true };
});
const route = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => undefined,
  useLocation: ({ select }: { select: (location: { pathname: string }) => unknown }) =>
    select(route),
}));
vi.mock("../sidebar/Sidebar", () => ({ default: () => <nav data-thread-sidebar /> }));
vi.mock("../../rpc/serverState", async () => {
  const actual =
    await vi.importActual<typeof import("../../rpc/serverState")>("../../rpc/serverState");
  return { ...actual, useServerKeybindings: () => DEFAULT_BINDINGS };
});

import { SidebarProvider } from "../ui/sidebar";
import { AppSidebarLayout } from "./AppSidebarLayout";
import { WindowTitleBarControls } from "./WindowTitleBarControls";

describe("AppSidebarLayout on desktop", () => {
  afterEach(() => {
    route.pathname = "/";
  });

  it("renders the window sidebar toggle after the page so its drag region cannot cover it", () => {
    const markup = renderToStaticMarkup(
      <AppSidebarLayout>
        <header className="drag-region" data-page-header />
      </AppSidebarLayout>,
    );
    const toggleAt = markup.indexOf('aria-label="Toggle sidebar"');
    expect(toggleAt).toBeGreaterThan(-1);
    expect(toggleAt).toBeGreaterThan(markup.indexOf("data-page-header"));
    expect(markup).not.toContain("Previous settings page");
  });

  it("replaces the sidebar toggle with back and forward on Settings", () => {
    route.pathname = "/settings/voice";
    const markup = renderToStaticMarkup(
      <AppSidebarLayout>
        <header className="drag-region" data-page-header />
      </AppSidebarLayout>,
    );
    expect(markup).not.toContain('aria-label="Toggle sidebar"');
    expect(markup.indexOf('aria-label="Previous settings page"')).toBeGreaterThan(
      markup.indexOf("data-page-header"),
    );
    expect(markup).toContain('aria-label="Next settings page"');
  });

  it("keeps the toggle on Settings while the page list is hidden", () => {
    route.pathname = "/settings/voice";
    const markup = renderToStaticMarkup(
      <SidebarProvider defaultOpen={false}>
        <WindowTitleBarControls />
      </SidebarProvider>,
    );
    expect(markup).toContain('aria-label="Toggle sidebar"');
    expect(markup).toContain('aria-label="Previous settings page"');
  });
});
