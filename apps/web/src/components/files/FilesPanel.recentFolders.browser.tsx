import "../../index.css";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

const mocks = vi.hoisted(() => ({
  listDirectory: vi.fn(),
  useResolvedWorkspace: vi.fn(),
}));
vi.mock("../../hooks/useResolvedWorkspace", () => ({
  useResolvedWorkspace: mocks.useResolvedWorkspace,
}));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({
    projects: {
      listDirectory: mocks.listDirectory,
      entryActions: async () => ({
        createFile: { allowed: false },
        createFolder: { allowed: false },
        delete: { allowed: false, permanent: false },
      }),
      onDirectoryChange: () => () => undefined,
    },
  }),
}));
vi.mock("./FilesPanel.preview", () => ({
  FilesPanelPreview: () => <div data-testid="files-preview" />,
}));

import { FilesPanelContent } from "./FilesPanel";
import { createFilesPanelWorkspaceKey } from "./FilesPanel.workspace";
import { useRightPanelTabsStore } from "../../stores/rightPanel/rightPanelTabs.store";
import { useFilesPanelStore } from "../../stores/files/filesPanel.store";
import { openPathFromChat } from "../../stores/files/filesPanel.open";

const PROJECT_ROOT = "/Users/youpele/DevWorld/bigbud";
const EXTERNAL_ROOT = "/Users/youpele/Desktop";
const PROJECT_KEY = createFilesPanelWorkspaceKey({
  projectId: "project-a",
  workspaceRoot: PROJECT_ROOT,
  executionTargetId: "local",
});
const EXTERNAL_KEY = createFilesPanelWorkspaceKey({
  workspaceRoot: EXTERNAL_ROOT,
  executionTargetId: "local",
});
const PROJECT = { id: "project-a", name: "bigbud", cwd: PROJECT_ROOT };
const entry = (path: string) => ({ path, position: null, scrollTop: null });

function resetPanel() {
  useFilesPanelStore.setState({
    open: false,
    workspaceRootOverride: null,
    workspaceExecutionTargetIdOverride: null,
    previewPath: null,
    previewPosition: null,
    fileOpenRequest: null,
    directoryNavigationRequest: null,
    directoryNavigationRevision: 0,
    workspaceKey: null,
    histories: {},
    historyKeys: [],
    recentFolders: {},
    recentFolderKeys: [],
  });
  useRightPanelTabsStore.setState({ activeKind: null, activeTabId: null, openTabs: [] });
}

async function waitForWorkspace(key: string) {
  await vi.waitFor(() => expect(useFilesPanelStore.getState().workspaceKey).toBe(key));
}

beforeEach(() => {
  resetPanel();
  mocks.listDirectory.mockReset().mockResolvedValue({
    entries: [{ path: "README.md", kind: "file" }],
  });
  mocks.useResolvedWorkspace.mockReturnValue({
    project: PROJECT,
    cwd: PROJECT_ROOT,
    executionTargetId: undefined,
  });
});

it("retains A and B folders and restores A from the tray after navigating A→B→A", async () => {
  const view = await render(<FilesPanelContent />);
  try {
    await waitForWorkspace(PROJECT_KEY);
    await openPathFromChat(`${PROJECT_ROOT}/src`, PROJECT_ROOT, "directory", "local");
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().directoryNavigationRequest).toBeNull(),
    );

    await openPathFromChat(EXTERNAL_ROOT, PROJECT_ROOT, "directory", "local");
    await waitForWorkspace(EXTERNAL_KEY);
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().directoryNavigationRequest).toBeNull(),
    );

    useFilesPanelStore.getState().openPreview(entry("Desktop.md"));
    expect(useFilesPanelStore.getState().histories[PROJECT_KEY]).toBeUndefined();
    expect(
      useFilesPanelStore.getState().histories[EXTERNAL_KEY]?.entries.map((item) => item.path),
    ).toEqual(["Desktop.md"]);
    expect(useFilesPanelStore.getState().recentFolders[PROJECT_KEY]).toEqual([
      { root: EXTERNAL_ROOT, path: "", executionTargetId: "local" },
      { root: PROJECT_ROOT, path: "src", executionTargetId: "local" },
    ]);

    await page.getByRole("button", { name: "Recent files" }).click();
    await page.getByRole("menuitemradio", { name: new RegExp(`src · ${PROJECT_ROOT}`) }).click();
    await waitForWorkspace(PROJECT_KEY);
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().directoryNavigationRequest).toBeNull(),
    );

    expect(useFilesPanelStore.getState().workspaceRootOverride).toBe(PROJECT_ROOT);
    expect(
      useFilesPanelStore.getState().histories[EXTERNAL_KEY]?.entries.map((item) => item.path),
    ).toEqual(["Desktop.md"]);
    expect(useFilesPanelStore.getState().recentFolders[PROJECT_KEY]).toEqual([
      { root: PROJECT_ROOT, path: "src", executionTargetId: "local" },
      { root: EXTERNAL_ROOT, path: "", executionTargetId: "local" },
    ]);
    expect(mocks.listDirectory.mock.calls.some(([request]) => request.cwd === PROJECT_ROOT)).toBe(
      true,
    );
    expect(mocks.listDirectory.mock.calls.some(([request]) => request.cwd === EXTERNAL_ROOT)).toBe(
      true,
    );
  } finally {
    await view.unmount();
  }
});

it("uses the selected project owner when an external directory request mounts the panel", async () => {
  useFilesPanelStore.getState().recordRecentFolder(PROJECT_KEY, {
    root: PROJECT_ROOT,
    path: "docs",
    executionTargetId: "local",
  });
  useFilesPanelStore.getState().setWorkspaceKey(PROJECT_KEY);
  useFilesPanelStore.getState().openPreview(entry("README.md"));
  await openPathFromChat(EXTERNAL_ROOT, PROJECT_ROOT, "directory", "local");

  const view = await render(<FilesPanelContent />);
  try {
    await waitForWorkspace(EXTERNAL_KEY);
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().directoryNavigationRequest).toBeNull(),
    );
    useFilesPanelStore.getState().openPreview(entry("README.md"));
    expect(
      useFilesPanelStore.getState().histories[PROJECT_KEY]?.entries.map((item) => item.path),
    ).toEqual(["README.md"]);
    expect(
      useFilesPanelStore.getState().histories[EXTERNAL_KEY]?.entries.map((item) => item.path),
    ).toEqual(["README.md"]);
    expect(useFilesPanelStore.getState().recentFolders[PROJECT_KEY]).toEqual([
      { root: EXTERNAL_ROOT, path: "", executionTargetId: "local" },
      { root: PROJECT_ROOT, path: "docs", executionTargetId: "local" },
    ]);
    expect(useFilesPanelStore.getState().workspaceKey).toBe(EXTERNAL_KEY);
  } finally {
    await view.unmount();
  }
});

it.each([true, false])(
  "returns to an unvisited project root (panel already mounted: %s)",
  async (mounted) => {
    const initial = mounted ? await render(<FilesPanelContent />) : null;
    if (initial) await waitForWorkspace(PROJECT_KEY);
    await openPathFromChat(EXTERNAL_ROOT, PROJECT_ROOT, "directory", "local");
    const view = initial ?? (await render(<FilesPanelContent />));
    try {
      await waitForWorkspace(EXTERNAL_KEY);
      await page.getByRole("button", { name: "Recent files" }).click();
      const folders = page.getByRole("menuitemradio");
      await expect.element(folders.nth(0)).toMatchTextContent(EXTERNAL_ROOT);
      await expect.element(folders.nth(1)).toMatchTextContent(PROJECT_ROOT);
      await folders.nth(1).click();
      await waitForWorkspace(PROJECT_KEY);
      await vi.waitFor(() =>
        expect(useFilesPanelStore.getState().directoryNavigationRequest).toBeNull(),
      );
      expect(
        useFilesPanelStore.getState().recentFolders[PROJECT_KEY]?.map((entry) => entry.root),
      ).toEqual([PROJECT_ROOT, EXTERNAL_ROOT]);
    } finally {
      await view.unmount();
    }
  },
);

it("does not record folders loaded only to show a file preview", async () => {
  const view = await render(<FilesPanelContent />);
  try {
    await waitForWorkspace(PROJECT_KEY);
    await openPathFromChat(`${PROJECT_ROOT}/src/README.md`, PROJECT_ROOT, "file", "local");
    await vi.waitFor(() =>
      expect(
        mocks.listDirectory.mock.calls.some(([request]) => request.relativePath === "src"),
      ).toBe(true),
    );
    expect(useFilesPanelStore.getState().recentFolders[PROJECT_KEY]).toBeUndefined();
  } finally {
    await view.unmount();
  }
});
