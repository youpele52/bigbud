import "../../index.css";

import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { SidebarProvider } from "../ui/sidebar";

const openBrowserPanelMock = vi.hoisted(() => vi.fn());

vi.mock("~/stores/browser/browserPanel.actions", () => ({
  openBrowserPanel: openBrowserPanelMock,
}));

import { useWhatsNewStore, resetWhatsNewStoreForTests } from "../../stores/ui/whatsNew.store";
import { loadWhatsNewNotes } from "../whats-new/WhatsNewDialog.content";
import { SidebarHelpMenu } from "./SidebarHelpMenu";

vi.mock("../whats-new/WhatsNewDialog.content", { spy: true });

const helpDestinations = [
  ["Getting started", "https://bigbud.app/docs/#getting-started"],
  ["Using bigbud", "https://bigbud.app/docs/#using-bigbud"],
  ["Keyboard shortcuts", "https://bigbud.app/docs/#6-keyboard-shortcuts"],
  ["Tutorials", "https://www.youtube.com/@bigbudapp"],
  ["Follow bigbud on X", "https://x.com/bigbudapp"],
] as const;

async function mountHelpMenu() {
  const host = document.createElement("div");
  document.body.append(host);
  const screen = await render(
    <SidebarProvider defaultOpen>
      <SidebarHelpMenu />
    </SidebarProvider>,
    { container: host },
  );

  const cleanup = async () => {
    await screen.unmount();
    host.remove();
  };

  return {
    [Symbol.asyncDispose]: cleanup,
    cleanup,
  };
}

describe("SidebarHelpMenu", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    openBrowserPanelMock.mockReset();
    resetWhatsNewStoreForTests();
  });

  it("opens each help destination in the in-app browser", async () => {
    await using _ = await mountHelpMenu();

    for (const [label, url] of helpDestinations) {
      await page.getByLabelText("Help").click();
      await page.getByRole("menuitem", { name: label }).click();
      expect(openBrowserPanelMock).toHaveBeenLastCalledWith({ url });
    }
  });

  it("opens the bundled release notes in the What's new dialog", async () => {
    await using _ = await mountHelpMenu();
    await page.getByLabelText("Help").click();
    await page.getByRole("menuitem", { name: "What's new?" }).click();
    await vi.waitFor(() => expect(useWhatsNewStore.getState().open).toBe(true));
    const { opening } = useWhatsNewStore.getState();
    expect(opening).toMatchObject({ openedBy: "help", offerName: false });
    expect(opening?.notes.highlights.length).toBeGreaterThan(0);
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it("opens the website changelog when the build has no notes", async () => {
    vi.mocked(loadWhatsNewNotes).mockResolvedValueOnce(null);
    await using _ = await mountHelpMenu();
    await page.getByLabelText("Help").click();
    await page.getByRole("menuitem", { name: "What's new?" }).click();
    await vi.waitFor(() =>
      expect(openBrowserPanelMock).toHaveBeenCalledWith({
        url: "https://bigbud.app/changelog/#whats-new",
      }),
    );
  });
});
