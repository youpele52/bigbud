import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ listDirectory: vi.fn() }));
vi.mock("../../rpc/nativeApi", async (original) => ({
  ...(await original<typeof import("../../rpc/nativeApi")>()),
  readNativeApi: () => ({
    projects: {
      authorizeFilePreview: async () => "test-grant",
      listDirectory: mocks.listDirectory,
    },
  }),
}));

import { useBrowserPanelStore } from "../browser/browser.store";
import { useRightPanelTabsStore } from "../rightPanel/rightPanelTabs.store";
import { useFilesPanelStore } from "./filesPanel.store";
import { openPathFromChat, resolvePathKindFromWorkspace } from "./filesPanel.open";

function resetFilesPanelState() {
  useBrowserPanelStore.setState({
    open: false,
    tabsById: {},
  });
  useFilesPanelStore.setState({
    open: false,
    workspaceRootOverride: null,
    workspaceExecutionTargetIdOverride: null,
    previewPath: null,
    previewPosition: null,
    fileOpenRequest: null,
    directoryNavigationRequest: null,
  });
  useRightPanelTabsStore.setState({ activeKind: null, activeTabId: null, openTabs: [] });
}

describe("openPathFromChat", () => {
  const executionTargets = [
    "local",
    "ssh:host=devbox&transport=direct",
    "ssh:host=devbox&transport=agent",
  ] as const;

  it.each(executionTargets)(
    "preserves %s when opening worktree files and directories",
    async (executionTargetId) => {
      resetFilesPanelState();
      const workspaceRoot = "/srv/worktrees/feature";

      await openPathFromChat(
        `${workspaceRoot}/src/main.ts:8:3`,
        workspaceRoot,
        "file",
        executionTargetId,
      );

      expect(useFilesPanelStore.getState()).toMatchObject({
        workspaceRootOverride: workspaceRoot,
        workspaceExecutionTargetIdOverride: executionTargetId,
        fileOpenRequest: {
          path: "src/main.ts",
          position: { line: 8, column: 3 },
          workspaceRootOverride: workspaceRoot,
        },
      });

      await openPathFromChat(`${workspaceRoot}/src`, workspaceRoot, "directory", executionTargetId);

      expect(useFilesPanelStore.getState()).toMatchObject({
        workspaceRootOverride: workspaceRoot,
        workspaceExecutionTargetIdOverride: executionTargetId,
        directoryNavigationRequest: { path: "src", workspaceRootOverride: workspaceRoot },
      });
    },
  );

  it.each(executionTargets)("preserves %s in browser previews", async (executionTargetId) => {
    for (const relativePath of ["public/index.html", "images/photo.png", "docs/guide.pdf"]) {
      resetFilesPanelState();
      await openPathFromChat(
        `/srv/worktrees/feature/${relativePath}`,
        "/srv/worktrees/feature",
        "file",
        executionTargetId,
      );
      const tab = await vi.waitFor(() => {
        const first = Object.values(useBrowserPanelStore.getState().tabsById)[0];
        expect(first).toBeDefined();
        return first!;
      });
      const params = new URL(tab.url, "http://localhost").searchParams;
      expect(params.get("grant")).toBe(
        executionTargetId.includes("transport=direct") ? "test-grant" : null,
      );
      expect(params.get("cwd")).toBe("/srv/worktrees/feature");
      expect(params.get("relativePath")).toBe(relativePath);
      expect(params.get("executionTargetId")).toBe(
        executionTargetId === "local" ? null : executionTargetId,
      );
      expect(useFilesPanelStore.getState().fileOpenRequest).toBeNull();
    }
  });

  it.each(["file", "directory"] as const)(
    "pairs an external remote %s root override with its target in the open request",
    async (kind) => {
      resetFilesPanelState();
      await openPathFromChat("/srv/other/README.md", "/srv/project", kind, "ssh:vps");
      const state = useFilesPanelStore.getState();
      expect(state.workspaceExecutionTargetIdOverride).toBe("ssh:vps");
      if (kind === "file") {
        expect(state.workspaceRootOverride).toBe("/srv/other");
        expect(state.fileOpenRequest).toMatchObject({ path: "README.md" });
      } else {
        expect(state.workspaceRootOverride).toBe("/srv/other/README.md");
        expect(state.directoryNavigationRequest).toMatchObject({ path: "" });
      }
    },
  );

  it("replaces a stale remote override when opening a local workspace result", async () => {
    resetFilesPanelState();
    await openPathFromChat("/srv/project/remote.md", "/srv/project", "file", "ssh:vps");
    await openPathFromChat(
      "/Users/alice/project/local.md",
      "/Users/alice/project",
      "file",
      "local",
    );
    expect(useFilesPanelStore.getState()).toMatchObject({
      workspaceRootOverride: "/Users/alice/project",
      workspaceExecutionTargetIdOverride: "local",
      fileOpenRequest: { path: "local.md", requestId: 2 },
    });
  });

  it("opens workspace html files in the browser panel before the file viewer", async () => {
    resetFilesPanelState();

    await openPathFromChat("/Users/alice/project/public/index.html", "/Users/alice/project");

    const browserTabIds = Object.keys(useBrowserPanelStore.getState().tabsById);
    expect(useBrowserPanelStore.getState()).toMatchObject({
      open: true,
      tabsById: {
        [browserTabIds[0] ?? ""]: {
          url: expect.stringContaining("/api/workspace-file-preview?"),
        },
      },
    });
    expect(useFilesPanelStore.getState().fileOpenRequest).toBeNull();
  });

  it("opens markdown files in the files panel when browser preview is unavailable", async () => {
    resetFilesPanelState();

    await openPathFromChat("/Users/alice/project/README.md", "/Users/alice/project");

    expect(useFilesPanelStore.getState()).toMatchObject({
      open: true,
      workspaceRootOverride: "/Users/alice/project",
      fileOpenRequest: {
        path: "README.md",
        position: null,
        workspaceRootOverride: "/Users/alice/project",
        requestId: 1,
      },
    });
    expect(Object.keys(useBrowserPanelStore.getState().tabsById)).toHaveLength(0);
  });

  it("opens supported files outside the current workspace inside the files panel", async () => {
    resetFilesPanelState();

    await openPathFromChat("/Users/alice/other-project/README.md", "/Users/alice/project");

    expect(useFilesPanelStore.getState()).toMatchObject({
      open: true,
      workspaceRootOverride: "/Users/alice/other-project",
      fileOpenRequest: {
        path: "README.md",
        position: null,
        workspaceRootOverride: "/Users/alice/other-project",
        requestId: 1,
      },
    });
  });

  it("opens another project's search row by absolute path, rooted at that project", async () => {
    resetFilesPanelState();
    const otherRoot = "/Users/alice/other-project";

    // Search passes the row's own root; the current project is never consulted.
    await openPathFromChat(`${otherRoot}/src/a.ts:4`, otherRoot);
    expect(useFilesPanelStore.getState()).toMatchObject({
      workspaceRootOverride: otherRoot,
      fileOpenRequest: {
        path: "src/a.ts",
        position: { line: 4, column: null },
        workspaceRootOverride: otherRoot,
      },
    });

    await openPathFromChat(`${otherRoot}/src`, `${otherRoot}/`, "directory", "ssh:vps");
    expect(useFilesPanelStore.getState()).toMatchObject({
      workspaceRootOverride: otherRoot,
      workspaceExecutionTargetIdOverride: "ssh:vps",
      directoryNavigationRequest: { path: "src", workspaceRootOverride: otherRoot },
    });
  });

  it("opens workspace directories in the files panel tree", async () => {
    resetFilesPanelState();

    await openPathFromChat(
      "/Users/alice/project/src/components/",
      "/Users/alice/project",
      "directory",
    );

    expect(useFilesPanelStore.getState()).toMatchObject({
      open: true,
      workspaceRootOverride: "/Users/alice/project",
      previewPath: null,
      directoryNavigationRequest: {
        path: "src/components",
        workspaceRootOverride: "/Users/alice/project",
        requestId: 1,
      },
    });
    expect(useFilesPanelStore.getState().fileOpenRequest).toBeNull();
  });

  it("opens external directories by rooting the files panel to the target folder", async () => {
    resetFilesPanelState();

    await openPathFromChat("/Users/alice/other-project/docs", "/Users/alice/project", "directory");

    expect(useFilesPanelStore.getState()).toMatchObject({
      open: true,
      workspaceRootOverride: "/Users/alice/other-project/docs",
      previewPath: null,
      directoryNavigationRequest: {
        path: "",
        workspaceRootOverride: "/Users/alice/other-project/docs",
        requestId: 1,
      },
    });
    expect(useFilesPanelStore.getState().fileOpenRequest).toBeNull();
  });

  it("resolves extensionless files and dotted folders from the directory listing", async () => {
    mocks.listDirectory.mockResolvedValue({
      entries: [
        { path: "Images", kind: "directory" },
        { path: "README", kind: "file" },
        { path: "Images.v2", kind: "directory" },
        { path: "report:5", kind: "directory" },
      ],
    });

    expect(await resolvePathKindFromWorkspace("/repo/Images", "/repo", "ssh:vps")).toBe(
      "directory",
    );
    expect(await resolvePathKindFromWorkspace("/repo/README", "/repo", "ssh:vps")).toBe("file");
    expect(await resolvePathKindFromWorkspace("/repo/Images.v2", "/repo", "ssh:vps")).toBe(
      "directory",
    );
    expect(
      await resolvePathKindFromWorkspace("/repo/report:5", "/repo", "ssh:vps", "file", {
        literalPath: true,
      }),
    ).toBe("directory");
    expect(mocks.listDirectory).toHaveBeenCalledWith({
      cwd: "/repo",
      executionTargetId: "ssh:vps",
    });
  });

  it("distinguishes confirmed non-entries from unavailable workspace listings", async () => {
    mocks.listDirectory.mockResolvedValue({ entries: [] });
    await expect(
      resolvePathKindFromWorkspace("/repo/missing", "/repo", "local", "file", {
        requireMatch: true,
      }),
    ).resolves.toBe("missing");

    mocks.listDirectory.mockRejectedValue(new Error("Permission denied"));
    await expect(
      resolvePathKindFromWorkspace("/repo/settings", "/repo", "local", "file", {
        requireMatch: true,
      }),
    ).resolves.toBeUndefined();
  });

  it("routes relative slash-terminated folder paths within their workspace", async () => {
    resetFilesPanelState();

    await openPathFromChat("docs/", "/Users/alice/project", "directory", "ssh:vps");

    expect(useFilesPanelStore.getState()).toMatchObject({
      workspaceRootOverride: "/Users/alice/project",
      workspaceExecutionTargetIdOverride: "ssh:vps",
      directoryNavigationRequest: {
        path: "docs",
        workspaceRootOverride: "/Users/alice/project",
      },
    });
  });
});
