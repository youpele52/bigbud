import "../../index.css";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { FilePreviewHeader } from "./FilePreviewHeader";
import { FilesPanelHeader } from "./FilesPanel.header";
import {
  FilePreviewHistoryButton,
  FilePreviewHistoryWorkspace,
  FilePreviewRecentFolderWorkspace,
} from "./FilePreviewHistoryButton";
import { useFilesPanelStore } from "../../stores/files/filesPanel.store";
import { useFilesPanelRecentFolders } from "./useFilesPanelRecentFolders";

const FILES_AND_FOLDERS_WORKSPACE = {
  key: "project:fixture:/email-assistant::ssh:dev",
  root: "/email-assistant",
  executionTargetId: "ssh:dev",
};
const FOLDER_ONLY_WORKSPACE = { key: "project:fixture:/repo::local", root: "/repo" };
const LONG_RECENT_FILE = `src/${"long-file-name-".repeat(16)}.tsx`;
const LONG_RECENT_FOLDER = `packages/${"long-folder-name-".repeat(12)}`;

function RecentFolderRequestHarness({
  previewPath,
  onLoad,
}: {
  readonly previewPath: string | null;
  readonly onLoad: (path: string) => void;
}) {
  const request = useFilesPanelStore((state) => state.directoryNavigationRequest);
  const recordRecentFolder = useFilesPanelStore((state) => state.recordRecentFolder);
  const consumeRequest = useFilesPanelStore((state) => state.consumeDirectoryNavigationRequest);
  const [, setExpandedDirectories] = useState<Record<string, boolean>>({});
  useFilesPanelRecentFolders({
    workspaceRoot: "/repo",
    executionTargetId: "ssh:dev",
    workspaceKey: "project:fixture:/repo::ssh:dev",
    request,
    directoryStateByPath: {},
    loadDirectory: onLoad,
    setExpandedDirectories,
    recordRecentFolder,
    consumeRequest,
  });
  return <span data-incidental-preview={previewPath ?? "none"} />;
}

it("records explicit folder navigation, not workspace-root or preview loads", async () => {
  const key = "project:fixture:/repo::ssh:dev";
  useFilesPanelStore.setState({
    histories: {},
    historyKeys: [],
    recentFolders: {},
    recentFolderKeys: [],
    directoryNavigationRequest: null,
  });
  const loadedPaths: string[] = [];
  const onLoad = (path: string) => loadedPaths.push(path);
  const view = await render(<RecentFolderRequestHarness previewPath={null} onLoad={onLoad} />);
  try {
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().recentFolders[key]).toBeUndefined(),
    );
    await view.rerender(<RecentFolderRequestHarness previewPath="src/README.md" onLoad={onLoad} />);
    expect(useFilesPanelStore.getState().recentFolders[key]).toBeUndefined();

    useFilesPanelStore.getState().requestDirectoryNavigation("src", "/repo", "ssh:dev");
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().recentFolders[key]).toEqual([
        { root: "/repo", path: "src", executionTargetId: "ssh:dev" },
      ]),
    );
    expect(loadedPaths).toEqual(["src"]);
    expect(useFilesPanelStore.getState().directoryNavigationRequest).toBeNull();
  } finally {
    await view.unmount();
  }
});

it.each([360, 760])("opens recent files from the Files panel header at %ipx", async (width) => {
  const key = "fixture::local";
  useFilesPanelStore.setState({
    workspaceKey: key,
    previewPath: null,
    histories: {},
    historyKeys: [],
    recentFolders: {},
    recentFolderKeys: [],
  });
  const state = useFilesPanelStore.getState();
  for (const path of ["README.md", "DEPLOYMENT.md"])
    state.openPreview({ path, position: null, scrollTop: null });
  const view = await render(
    <FilePreviewHistoryWorkspace.Provider value={key}>
      <div className="dark bg-background text-foreground" style={{ width }}>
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
    const header = recent.element().closest("[data-files-panel-header]");
    expect(header).not.toBeNull();
    expect(header?.textContent).toBe("");
    expect(
      page
        .getByRole("button", { name: "Keep file tree open" })
        .element()
        .closest("[data-files-panel-header]"),
    ).toBe(header);
    await recent.hover();
    await expect.element(page.getByText("Recent files", { exact: true })).toBeVisible();
    await recent.click();
    const menu = page.getByRole("menu", { name: "Recently viewed files and folders" });
    await expect.element(menu).toBeVisible();
    expect(menu.element().querySelectorAll('[data-slot="menu-separator"]')).toHaveLength(0);
    await expect
      .element(page.getByRole("menuitemradio", { name: "DEPLOYMENT.md" }))
      .toHaveAttribute("aria-checked", "true");
    await page.getByRole("menuitemradio", { name: "README.md" }).click();
    expect(useFilesPanelStore.getState().previewPath).toBe("README.md");
  } finally {
    await view.unmount();
  }
});

it("lists recent files before folders with path-aware icons and a conditional divider", async () => {
  const key = "fixture::local";
  const folderKey = FILES_AND_FOLDERS_WORKSPACE.key;
  useFilesPanelStore.setState({
    workspaceKey: key,
    previewPath: null,
    histories: {},
    historyKeys: [],
    recentFolders: {
      [folderKey]: [
        { root: "/email-assistant", path: LONG_RECENT_FOLDER, executionTargetId: "ssh:dev" },
        { root: "/email-assistant", path: "", executionTargetId: "ssh:dev" },
      ],
    },
    recentFolderKeys: [folderKey],
  });
  const state = useFilesPanelStore.getState();
  state.openPreview({ path: "README.md", position: null, scrollTop: null });
  state.openPreview({ path: LONG_RECENT_FILE, position: null, scrollTop: null });
  const view = await render(
    <FilePreviewHistoryWorkspace.Provider value={key}>
      <FilePreviewRecentFolderWorkspace.Provider value={FILES_AND_FOLDERS_WORKSPACE}>
        <div style={{ position: "fixed", top: 0, right: 0 }}>
          <FilePreviewHistoryButton recent />
        </div>
      </FilePreviewRecentFolderWorkspace.Provider>
    </FilePreviewHistoryWorkspace.Provider>,
  );
  try {
    await page.getByRole("button", { name: "Recent files" }).click();
    const menu = page.getByRole("menu", { name: "Recently viewed files and folders" });
    await expect.element(menu).toBeVisible();
    const menuElement = menu.element();
    const rows = Array.from(menuElement.querySelectorAll('[data-slot="menu-radio-item"]'));
    expect(rows.map((row) => row.textContent?.trim())).toEqual([
      LONG_RECENT_FILE,
      "README.md",
      LONG_RECENT_FOLDER,
      "/email-assistant",
    ]);
    expect(menuElement.querySelectorAll('[data-slot="menu-separator"]')).toHaveLength(1);
    expect(menuElement.querySelectorAll('img[aria-hidden="true"]')).toHaveLength(4);
    expect(menuElement.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    expect(menuElement.getBoundingClientRect().width).toBeLessThanOrEqual(448);

    const iconRects = rows.map((row) => {
      const icon = row.querySelector("img");
      const label = row.querySelector<HTMLElement>("[data-recent-path-label]");
      expect(icon).not.toBeNull();
      expect(label).not.toBeNull();
      const iconRect = icon!.getBoundingClientRect();
      const labelRect = label!.getBoundingClientRect();
      expect(
        Math.abs(iconRect.top + iconRect.height / 2 - (labelRect.top + labelRect.height / 2)),
      ).toBeLessThan(1);
      expect(labelRect.left).toBeGreaterThan(iconRect.right);
      expect(getComputedStyle(label!).whiteSpace).toBe("nowrap");
      expect(row.getBoundingClientRect().width).toBeLessThanOrEqual(menuElement.clientWidth);
      return { icon: iconRect, label: labelRect };
    });
    expect(new Set(iconRects.map(({ icon }) => Math.round(icon.left))).size).toBe(1);
    expect(new Set(iconRects.map(({ label }) => Math.round(label.left))).size).toBe(1);
    expect(
      rows[0]!.querySelector<HTMLElement>("[data-recent-path-label]")!.scrollWidth,
    ).toBeGreaterThan(rows[0]!.querySelector<HTMLElement>("[data-recent-path-label]")!.clientWidth);
    expect(menuElement.querySelector('[title="' + LONG_RECENT_FILE + '"]')).not.toBeNull();
    await expect
      .element(page.getByRole("menuitemradio", { name: LONG_RECENT_FILE }))
      .toHaveAttribute("aria-checked", "true");
    await expect
      .element(page.getByRole("menuitemradio", { name: "README.md" }))
      .toHaveAttribute("aria-checked", "false");
    await expect
      .element(page.getByRole("menuitemradio", { name: LONG_RECENT_FOLDER }))
      .toHaveAttribute("aria-checked", "false");
    await page.getByRole("menuitemradio", { name: "/email-assistant" }).click();
    expect(useFilesPanelStore.getState().directoryNavigationRequest).toMatchObject({
      path: "",
      workspaceRootOverride: "/email-assistant",
      workspaceExecutionTargetIdOverride: "ssh:dev",
    });
  } finally {
    await view.unmount();
  }
});

it("shows folder-only history without a divider", async () => {
  const folderKey = FOLDER_ONLY_WORKSPACE.key;
  useFilesPanelStore.setState({
    workspaceKey: null,
    previewPath: null,
    histories: {},
    historyKeys: [],
    recentFolders: { [folderKey]: [{ root: "/repo", path: "docs" }] },
    recentFolderKeys: [folderKey],
  });
  const view = await render(
    <FilePreviewRecentFolderWorkspace.Provider value={FOLDER_ONLY_WORKSPACE}>
      <FilesPanelHeader />
    </FilePreviewRecentFolderWorkspace.Provider>,
  );
  try {
    await page.getByRole("button", { name: "Recent files" }).click();
    const menu = page.getByRole("menu", { name: "Recently viewed files and folders" });
    await expect.element(menu).toBeVisible();
    expect(menu.element().querySelectorAll('[data-slot="menu-separator"]')).toHaveLength(0);
    expect(menu.element().querySelectorAll('[data-slot="menu-radio-item"]')).toHaveLength(1);
    expect(menu.element().querySelector('img[aria-hidden="true"]')).not.toBeNull();
    await expect
      .element(page.getByRole("menuitemradio", { name: "docs" }))
      .toHaveAttribute("aria-checked", "true");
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
      const menu = page.getByRole("menu", { name: "Recently viewed files and folders" });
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
