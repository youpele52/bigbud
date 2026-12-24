import "../../index.css";
import { useEffect, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { recentFilePaths } from "../../stores/files/filesPanel.history";
import { useFilesPanelStore } from "../../stores/files/filesPanel.store";
import {
  FilePreviewHistoryButton,
  FilePreviewHistoryWorkspace,
  FilePreviewRecentFolderWorkspace,
} from "./FilePreviewHistoryButton";
import { FilePreviewHeader } from "./FilePreviewHeader";
import { useFilesPanelHistory } from "./useFilesPanelHistory";
import type { DirectoryState } from "./FilesPanel.shared";

const mocks = vi.hoisted(() => ({ listDirectory: vi.fn(), notifyRemoved: vi.fn() }));
vi.mock("./FilesPanel.historyNotification", () => ({
  notifyRemovedFileHistoryEntries: mocks.notifyRemoved,
}));
vi.mock("../../rpc/nativeApi", async (original) => ({
  ...(await original<typeof import("../../rpc/nativeApi")>()),
  readNativeApi: () => ({ projects: { listDirectory: mocks.listDirectory } }),
}));

const WORKSPACE = {
  key: "project:fixture:/workspace::ssh:dev",
  root: "/workspace",
  executionTargetId: "ssh:dev",
};

function HistoryRestoreHarness({ children }: { readonly children: ReactNode }) {
  const { restoreCurrentPreview } = useFilesPanelHistory({
    workspaceKey: WORKSPACE.key,
    workspaceRoot: WORKSPACE.root,
    workspaceExecutionTargetId: WORKSPACE.executionTargetId,
    directoryStateByPath: {},
  });
  useEffect(() => {
    void restoreCurrentPreview();
  }, [restoreCurrentPreview]);
  return children;
}

function HistoryRestoreOnLoadHarness({
  rootDirectoryState,
}: {
  readonly rootDirectoryState: DirectoryState | undefined;
}) {
  const { restoreCurrentPreview } = useFilesPanelHistory({
    workspaceKey: WORKSPACE.key,
    workspaceRoot: WORKSPACE.root,
    workspaceExecutionTargetId: WORKSPACE.executionTargetId,
    directoryStateByPath: rootDirectoryState ? { "": rootDirectoryState } : {},
  });
  useEffect(() => {
    void restoreCurrentPreview();
  }, [restoreCurrentPreview]);
  return null;
}

function HistoryNavigationHarness() {
  const { navigation } = useFilesPanelHistory({
    workspaceKey: WORKSPACE.key,
    workspaceRoot: WORKSPACE.root,
    workspaceExecutionTargetId: WORKSPACE.executionTargetId,
    directoryStateByPath: {},
  });
  useEffect(() => {
    navigation.byHistory(-1);
  }, [navigation]);
  return null;
}

function PreviewErrorHarness() {
  const { removePreviewIfMissing } = useFilesPanelHistory({
    workspaceKey: WORKSPACE.key,
    workspaceRoot: WORKSPACE.root,
    workspaceExecutionTargetId: WORKSPACE.executionTargetId,
    directoryStateByPath: {},
  });
  useEffect(() => {
    void removePreviewIfMissing(
      "bigbud",
      new Error("Failed to read workspace file preview: Workspace preview target is not a file."),
    );
  }, [removePreviewIfMissing]);
  return null;
}

function setCurrentHistory(path: string) {
  useFilesPanelStore.setState({
    workspaceKey: WORKSPACE.key,
    workspaceRootOverride: WORKSPACE.root,
    workspaceExecutionTargetIdOverride: WORKSPACE.executionTargetId,
    previewPath: null,
    previewPosition: null,
    directoryNavigationRequest: null,
    histories: {
      [WORKSPACE.key]: {
        entries: [{ path, position: null, scrollTop: null }],
        index: 0,
        recentPaths: [path],
      },
    },
  });
}

it("routes a stale recent-folder history entry to directory navigation instead of preview", async () => {
  mocks.listDirectory.mockReset().mockResolvedValue({
    entries: [{ path: "bigbud", kind: "directory" }],
  });
  setCurrentHistory("bigbud");
  const view = await render(<HistoryRestoreHarness>ready</HistoryRestoreHarness>);
  try {
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().directoryNavigationRequest).toMatchObject({
        path: "bigbud",
        workspaceRootOverride: WORKSPACE.root,
        workspaceExecutionTargetIdOverride: WORKSPACE.executionTargetId,
      }),
    );
    expect(useFilesPanelStore.getState().previewPath).toBeNull();
    expect(recentFilePaths(useFilesPanelStore.getState().histories[WORKSPACE.key]!)).toEqual([]);
    expect(mocks.listDirectory).toHaveBeenCalledWith({
      cwd: WORKSPACE.root,
      executionTargetId: WORKSPACE.executionTargetId,
    });
  } finally {
    await view.unmount();
  }
});

it("recovers the reported not-a-file preview failure as directory navigation", async () => {
  mocks.listDirectory.mockReset().mockResolvedValue({
    entries: [{ path: "bigbud", kind: "directory" }],
  });
  setCurrentHistory("bigbud");
  useFilesPanelStore.getState().setPreviewPath("bigbud");
  const view = await render(<PreviewErrorHarness />);
  try {
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().directoryNavigationRequest).toMatchObject({
        path: "bigbud",
        workspaceRootOverride: WORKSPACE.root,
        workspaceExecutionTargetIdOverride: WORKSPACE.executionTargetId,
      }),
    );
    expect(useFilesPanelStore.getState().previewPath).toBeNull();
  } finally {
    await view.unmount();
  }
});

it("does not apply delayed history navigation after a newer folder request", async () => {
  let finishLookup: ((value: { entries: { path: string; kind: string }[] }) => void) | undefined;
  mocks.listDirectory.mockReset().mockImplementation(
    () =>
      new Promise((resolve) => {
        finishLookup = resolve;
      }),
  );
  useFilesPanelStore.setState({
    workspaceKey: WORKSPACE.key,
    workspaceRootOverride: WORKSPACE.root,
    workspaceExecutionTargetIdOverride: WORKSPACE.executionTargetId,
    previewPath: "README.md",
    previewPosition: null,
    directoryNavigationRequest: null,
    histories: {
      [WORKSPACE.key]: {
        entries: [
          { path: "LICENSE", position: null, scrollTop: null },
          { path: "README.md", position: null, scrollTop: null },
        ],
        index: 1,
        recentPaths: ["README.md", "LICENSE"],
      },
    },
  });
  const view = await render(<HistoryNavigationHarness />);
  try {
    await vi.waitFor(() => expect(finishLookup).toBeDefined());
    const state = useFilesPanelStore.getState();
    state.requestDirectoryNavigation("docs", WORKSPACE.root, WORKSPACE.executionTargetId);
    const request = useFilesPanelStore.getState().directoryNavigationRequest;
    const revision = useFilesPanelStore.getState().directoryNavigationRevision;
    expect(request?.path).toBe("docs");
    if (request) useFilesPanelStore.getState().consumeDirectoryNavigationRequest(request.requestId);
    finishLookup?.({ entries: [{ path: "LICENSE", kind: "file" }] });
    await vi.waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledOnce());
    expect(useFilesPanelStore.getState().directoryNavigationRequest).toBeNull();
    expect(useFilesPanelStore.getState().directoryNavigationRevision).toBe(revision);
    expect(useFilesPanelStore.getState().previewPath).toBe("README.md");
    expect(useFilesPanelStore.getState().histories[WORKSPACE.key]?.index).toBe(1);
  } finally {
    await view.unmount();
  }
});

it("routes a stale directory when replaying backward through file history", async () => {
  mocks.listDirectory.mockReset().mockResolvedValue({
    entries: [{ path: "bigbud", kind: "directory" }],
  });
  useFilesPanelStore.setState({
    workspaceKey: WORKSPACE.key,
    workspaceRootOverride: WORKSPACE.root,
    workspaceExecutionTargetIdOverride: WORKSPACE.executionTargetId,
    previewPath: "README.md",
    previewPosition: null,
    directoryNavigationRequest: null,
    histories: {
      [WORKSPACE.key]: {
        entries: [
          { path: "bigbud", position: null, scrollTop: null },
          { path: "README.md", position: null, scrollTop: null },
        ],
        index: 1,
        recentPaths: ["README.md", "bigbud"],
      },
    },
  });
  const view = await render(<HistoryNavigationHarness />);
  try {
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().directoryNavigationRequest).toMatchObject({
        path: "bigbud",
        workspaceRootOverride: WORKSPACE.root,
        workspaceExecutionTargetIdOverride: WORKSPACE.executionTargetId,
      }),
    );
    expect(useFilesPanelStore.getState().previewPath).toBeNull();
    expect(recentFilePaths(useFilesPanelStore.getState().histories[WORKSPACE.key]!)).toEqual([
      "README.md",
    ]);
  } finally {
    await view.unmount();
  }
});

it("routes a stale recent-file menu row to its workspace folder", async () => {
  mocks.listDirectory.mockReset().mockResolvedValue({
    entries: [{ path: "bigbud", kind: "directory" }],
  });
  setCurrentHistory("bigbud");
  const view = await render(
    <FilePreviewHistoryWorkspace.Provider value={WORKSPACE.key}>
      <FilePreviewRecentFolderWorkspace.Provider value={WORKSPACE}>
        <FilePreviewHistoryButton recent />
      </FilePreviewRecentFolderWorkspace.Provider>
    </FilePreviewHistoryWorkspace.Provider>,
  );
  try {
    await page.getByRole("button", { name: "Recent files" }).click();
    await page.getByRole("menuitemradio", { name: "bigbud" }).click();
    await vi.waitFor(() =>
      expect(useFilesPanelStore.getState().directoryNavigationRequest).toMatchObject({
        path: "bigbud",
        workspaceRootOverride: WORKSPACE.root,
        workspaceExecutionTargetIdOverride: WORKSPACE.executionTargetId,
      }),
    );
    expect(useFilesPanelStore.getState().previewPath).toBeNull();
    expect(recentFilePaths(useFilesPanelStore.getState().histories[WORKSPACE.key]!)).toEqual([]);
  } finally {
    await view.unmount();
  }
});

it("retries restoring saved preview after root availability completes", async () => {
  mocks.listDirectory
    .mockReset()
    .mockRejectedValueOnce(new Error("Temporary transport failure"))
    .mockResolvedValue({ entries: [{ path: "LICENSE", kind: "file" }] });
  setCurrentHistory("LICENSE");
  const view = await render(<HistoryRestoreOnLoadHarness rootDirectoryState={undefined} />);
  try {
    await vi.waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledOnce());
    expect(useFilesPanelStore.getState().previewPath).toBeNull();
    expect(useFilesPanelStore.getState().histories[WORKSPACE.key]?.entries).toHaveLength(1);

    await view.rerender(
      <HistoryRestoreOnLoadHarness
        rootDirectoryState={{ entries: [], loading: false, error: null }}
      />,
    );
    await vi.waitFor(() => expect(useFilesPanelStore.getState().previewPath).toBe("LICENSE"));
    expect(mocks.listDirectory).toHaveBeenCalledTimes(2);
  } finally {
    await view.unmount();
  }
});

it("removes a confirmed-missing recent file while retaining unknown files", async () => {
  mocks.notifyRemoved.mockReset();
  mocks.listDirectory.mockReset().mockResolvedValueOnce({ entries: [] });
  setCurrentHistory("missing.txt");
  const view = await render(
    <FilePreviewHistoryWorkspace.Provider value={WORKSPACE.key}>
      <FilePreviewRecentFolderWorkspace.Provider value={WORKSPACE}>
        <FilePreviewHistoryButton recent />
      </FilePreviewRecentFolderWorkspace.Provider>
    </FilePreviewHistoryWorkspace.Provider>,
  );
  try {
    await page.getByRole("button", { name: "Recent files" }).click();
    await page.getByRole("menuitemradio", { name: "missing.txt" }).click();
    await vi.waitFor(() =>
      expect(recentFilePaths(useFilesPanelStore.getState().histories[WORKSPACE.key]!)).toEqual([]),
    );
    expect(useFilesPanelStore.getState().previewPath).toBeNull();
    expect(mocks.notifyRemoved).toHaveBeenCalledExactlyOnceWith(1);

    mocks.listDirectory.mockRejectedValueOnce(new Error("Temporary transport failure"));
    setCurrentHistory("unknown.txt");
    await view.rerender(
      <FilePreviewHistoryWorkspace.Provider value={WORKSPACE.key}>
        <FilePreviewRecentFolderWorkspace.Provider value={WORKSPACE}>
          <FilePreviewHistoryButton recent />
        </FilePreviewRecentFolderWorkspace.Provider>
      </FilePreviewHistoryWorkspace.Provider>,
    );
    await page.getByRole("button", { name: "Recent files" }).click();
    await page.getByRole("menuitemradio", { name: "unknown.txt" }).click();
    await vi.waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledTimes(2));
    expect(recentFilePaths(useFilesPanelStore.getState().histories[WORKSPACE.key]!)).toEqual([
      "unknown.txt",
    ]);
    expect(useFilesPanelStore.getState().previewPath).toBeNull();
    expect(mocks.notifyRemoved).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
  }
});

it("restores a valid extensionless file after confirming its directory entry kind", async () => {
  mocks.listDirectory.mockReset().mockResolvedValue({
    entries: [{ path: "LICENSE", kind: "file" }],
  });
  setCurrentHistory("LICENSE");
  const view = await render(<HistoryRestoreHarness>ready</HistoryRestoreHarness>);
  try {
    await vi.waitFor(() => expect(useFilesPanelStore.getState().previewPath).toBe("LICENSE"));
    expect(useFilesPanelStore.getState().directoryNavigationRequest).toBeNull();
  } finally {
    await view.unmount();
  }
});

it("keeps the tree open after Close file, even across a pending restore and root refresh", async () => {
  const path = "AGENTS.md";
  const result = { entries: [{ path, kind: "file" }] };
  let finishLookup!: (value: typeof result) => void;
  const pending = new Promise<typeof result>((resolve) => {
    finishLookup = resolve;
  });
  mocks.listDirectory.mockReset().mockResolvedValue(result).mockReturnValueOnce(pending);
  setCurrentHistory(path);
  const store = useFilesPanelStore.getState();
  const view = await render(<HistoryRestoreOnLoadHarness rootDirectoryState={undefined} />);
  try {
    await vi.waitFor(() => expect(mocks.listDirectory).toHaveBeenCalledOnce());
    store.openPreview({ path, position: null, scrollTop: null });
    await view.rerender(
      <>
        <HistoryRestoreOnLoadHarness rootDirectoryState={undefined} />
        <FilePreviewHeader
          breadcrumb={[{ id: path, label: path }]}
          absolutePath={`/workspace/${path}`}
          canNavigateBack={false}
          canNavigateForward={false}
          onNavigateBack={vi.fn()}
          onNavigateForward={vi.fn()}
          onClose={store.closePreview}
        />
      </>,
    );
    await page.getByRole("button", { name: "Close file", exact: true }).click();
    finishLookup(result);
    await view.rerender(
      <HistoryRestoreOnLoadHarness
        rootDirectoryState={{ entries: [], loading: false, error: null }}
      />,
    );
    expect(useFilesPanelStore.getState().previewPath).toBeNull();
    expect(mocks.listDirectory).toHaveBeenCalledOnce();
    expect(recentFilePaths(useFilesPanelStore.getState().histories[WORKSPACE.key]!)).toEqual([
      path,
    ]);
    store.openPreview({ path, position: null, scrollTop: null });
    expect(useFilesPanelStore.getState().previewPath).toBe(path);
  } finally {
    await view.unmount();
  }
});
