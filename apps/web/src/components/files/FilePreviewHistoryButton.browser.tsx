import "../../index.css";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { FilePreviewHeader } from "./FilePreviewHeader";
import { FilesPanelHeader } from "./FilesPanel.header";
import { FilePreviewHistoryButton, FilePreviewHistoryWorkspace } from "./FilePreviewHistoryButton";
import { useFilesPanelStore } from "../../stores/files/filesPanel.store";

it("opens recent files with one click before the navigation arrows", async () => {
  const key = "fixture::local";
  useFilesPanelStore.setState({
    workspaceKey: key,
    previewPath: null,
    histories: {},
    historyKeys: [],
  });
  const state = useFilesPanelStore.getState();
  for (const path of ["README.md", "DEPLOYMENT.md"])
    state.openPreview({ path, position: null, scrollTop: null });
  const view = await render(
    <FilePreviewHistoryWorkspace.Provider value={key}>
      <div className="dark bg-background text-foreground" style={{ width: 760 }}>
        <FilesPanelHeader treeControl={{ onClick: vi.fn() }} />
        <FilePreviewHeader
          absolutePath="/email-assistant/DEPLOYMENT.md"
          breadcrumb={[
            { id: "root", label: "email-assistant" },
            { id: "file", label: "DEPLOYMENT.md" },
          ]}
          canNavigateBack
          canNavigateForward={false}
          onNavigateBack={vi.fn()}
          onNavigateForward={vi.fn()}
        />
      </div>
    </FilePreviewHistoryWorkspace.Provider>,
  );
  try {
    const recent = page.getByRole("button", { name: "Recent files" });
    expect(recent.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      page.getByRole("button", { name: "Back" }).element().getBoundingClientRect().left,
    );
    await recent.hover();
    await expect.element(page.getByText("Recent files", { exact: true })).toBeVisible();
    await recent.click();
    await expect.element(page.getByRole("menu", { name: "Recently viewed files" })).toBeVisible();
    await page.getByRole("menuitemradio", { name: "README.md" }).click();
    expect(useFilesPanelStore.getState().previewPath).toBe("README.md");
  } finally {
    await view.unmount();
  }
});

it.each([true, false])(
  "anchors history under the held arrow (back=%s) without taking another step",
  async (back) => {
    const key = "fixture::ssh";
    useFilesPanelStore.setState({
      workspaceKey: key,
      previewPath: null,
      histories: {},
      historyKeys: [],
    });
    const state = useFilesPanelStore.getState();
    for (const path of ["a.md", "folder/b.md", "c.md"])
      state.openPreview({ path, position: null, scrollTop: null });
    state.moveHistory(-1);
    state.openPreview({ path: "d.md", position: null, scrollTop: null });
    const step = vi.fn();
    const view = await render(
      <FilePreviewHistoryWorkspace.Provider value={key}>
        <div style={{ marginLeft: 80, marginTop: 30 }}>
          <FilePreviewHistoryButton back canStep step={step} />
          <FilePreviewHistoryButton canStep={false} step={step} />
        </div>
      </FilePreviewHistoryWorkspace.Provider>,
    );
    try {
      const button = page.getByRole("button", { name: back ? "Back" : "Forward" });
      await button.click();
      expect(step).toHaveBeenCalledTimes(back ? 1 : 0);
      expect(document.querySelector('[role="menu"]')).toBeNull();
      button
        .element()
        .dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true }),
        );
      const menu = page.getByRole("menu", { name: "Recently viewed files" });
      await expect.element(menu).toBeVisible();
      await vi.waitFor(() => {
        const rect = button.element().getBoundingClientRect();
        const popup = menu.element().getBoundingClientRect();
        expect(Math.abs(popup.left - rect.left)).toBeLessThanOrEqual(1);
        expect(popup.top - rect.bottom).toBeCloseTo(2, 0);
      });
      expect(
        Array.from(
          menu.element().querySelectorAll('[role="menuitemradio"]'),
          (item) => item.textContent,
        ),
      ).toEqual(["d.md", "folder/b.md", "c.md", "a.md"]);
      await expect
        .element(page.getByRole("menuitemradio", { name: "d.md" }))
        .toHaveAttribute("aria-checked", "true");
      button.element().dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      button.element().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      expect(step).toHaveBeenCalledTimes(back ? 1 : 0);
      if (back) {
        await page.getByRole("menuitemradio", { name: "c.md" }).click();
        expect(useFilesPanelStore.getState().previewPath).toBe("c.md");
      } else {
        state.setWorkspaceKey("other::local");
        expect(useFilesPanelStore.getState().previewPath).toBeNull();
        await expect.element(menu).not.toBeInTheDocument();
        state.setWorkspaceKey(key);
        await expect.element(button).toHaveAttribute("aria-expanded", "false");
      }
      await expect.element(menu).not.toBeInTheDocument();
    } finally {
      await view.unmount();
    }
  },
);
