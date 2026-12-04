import "../../index.css";

import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";

import { useStore } from "../../stores/main";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { ProjectCatalogLoadMore } from "./ProjectCatalogMenuItems";

const { loadMore, api } = vi.hoisted(() => ({ loadMore: vi.fn(async () => {}), api: {} }));
vi.mock("../../rpc/nativeApi", () => ({ readNativeApi: () => api }));
vi.mock("../../routes/-__root.bounded-bootstrap", () => ({
  loadMoreProjectCatalog: loadMore,
}));

const initialState = useStore.getState();

afterEach(async () => {
  await cleanup();
  useStore.setState(initialState);
  loadMore.mockClear();
});

describe("project catalog menu controls", () => {
  it("loads the selected scope and reflects loading, retry, and exhaustion", async () => {
    useStore.setState({
      projectCatalogRetryHeadByScope: { local: true, remote: true },
      projectCatalogRemainingCountByScope: { local: 2, remote: 8 },
      projectCatalogLoadingByScope: { local: false, remote: false },
      projectCatalogErrorByScope: { local: undefined, remote: "failed" },
    });
    await render(
      <Menu>
        <MenuTrigger>Open</MenuTrigger>
        <MenuPopup>
          <ProjectCatalogLoadMore scope="local" />
          <ProjectCatalogLoadMore scope="remote" />
        </MenuPopup>
      </Menu>,
    );
    const trigger = page.getByRole("button", { name: "Open" });
    await trigger.click();
    await page.getByRole("menuitem", { name: "Load 2 more projects" }).click();
    expect(loadMore).toHaveBeenCalledWith({ api, scope: "local" });
    await page.getByRole("menuitem", { name: "Retry loading workspaces" }).click();
    expect(loadMore).toHaveBeenCalledWith({ api, scope: "remote" });
    useStore.setState({ projectCatalogLoadingByScope: { local: true, remote: false } });
    await expect
      .element(page.getByRole("menuitem", { name: "Loading projects..." }))
      .toBeDisabled();
    useStore.setState({
      projectCatalogLoadingByScope: { local: false, remote: false },
      projectCatalogRetryHeadByScope: { local: false, remote: false },
      projectCatalogCursorByScope: { local: null, remote: null },
    });
    await expect
      .element(page.getByRole("menuitem", { name: "Retry loading workspaces" }))
      .not.toBeInTheDocument();
  });
});
