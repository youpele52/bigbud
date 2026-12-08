import { describe, expect, it } from "vitest";

import {
  createFilesPanelWorkspaceKey,
  createFilesPanelWorkspaceKeys,
  createFilesPanelWorkspaceKeysForPanel,
  resolveFilesPanelWorkspaceRootOverride,
} from "./FilesPanel.workspace";

describe("createFilesPanelWorkspaceKey", () => {
  it("keys project history by its absolute root, so worktrees never share or prune entries", () => {
    const key = (workspaceRoot: string) =>
      createFilesPanelWorkspaceKey({
        projectId: "project-1",
        workspaceRoot,
        executionTargetId: "local:a",
      });
    expect(key("/worktrees/a/")).toBe("project:project-1:/worktrees/a::local:a");
    expect(key("/worktrees/b")).not.toBe(key("/worktrees/a"));
  });

  it("shares recent-chat history by normalized directory and execution target", () => {
    expect(
      createFilesPanelWorkspaceKey({
        workspaceRoot: "/workspace/demo/",
        executionTargetId: "local:a",
      }),
    ).toBe("chat:/workspace/demo::local:a");
  });

  it("keeps recent folders owned by the project while file history follows an external root", () => {
    const keys = createFilesPanelWorkspaceKeysForPanel({
      projectId: "project-1",
      projectWorkspaceRoot: "/Users/youpele/DevWorld/bigbud",
      projectExecutionTargetId: "local",
      workspaceRootOverride: "/Users/youpele/Desktop",
      activeWorkspaceRoot: "/Users/youpele/Desktop",
      activeWorkspaceExecutionTargetId: "local",
    });
    expect(keys).toEqual({
      workspaceKey: "chat:/Users/youpele/Desktop::local",
      recentFolderWorkspaceKey: "project:project-1:/Users/youpele/DevWorld/bigbud::local",
    });
  });

  it("keeps recent-folder history stable across thread-specific file histories", () => {
    const first = createFilesPanelWorkspaceKeys({
      projectId: "project-1",
      workspaceRoot: "/worktrees/a",
      executionTargetId: "ssh:dev",
      isolatedId: "thread-1",
    });
    const second = createFilesPanelWorkspaceKeys({
      projectId: "project-1",
      workspaceRoot: "/worktrees/a",
      executionTargetId: "ssh:dev",
      isolatedId: "thread-2",
    });

    expect(first.workspaceKey).toBe(second.workspaceKey);
    expect(first.recentFolderWorkspaceKey).toBe(second.recentFolderWorkspaceKey);
    expect(first.recentFolderWorkspaceKey).toBe("project:project-1:/worktrees/a::ssh:dev");
  });

  it("isolates chats without a directory", () => {
    expect(createFilesPanelWorkspaceKey({ workspaceRoot: null, isolatedId: "thread-1" })).toBe(
      "isolated:thread-1::local",
    );
  });
});

describe("resolveFilesPanelWorkspaceRootOverride", () => {
  const base = {
    requestedExecutionTargetId: null,
    workspaceRoot: "/work/current",
    workspaceExecutionTargetId: "local",
  };

  it("treats a request for the panel's own root as the project workspace", () => {
    expect(
      resolveFilesPanelWorkspaceRootOverride({ ...base, requestedRoot: "/work/current/" }),
    ).toBe(null);
    expect(
      resolveFilesPanelWorkspaceRootOverride({
        ...base,
        requestedRoot: "/work/current",
        requestedExecutionTargetId: "local",
      }),
    ).toBe(null);
  });

  it("keeps another project's root, or the same folder on another target, as its own workspace", () => {
    expect(resolveFilesPanelWorkspaceRootOverride({ ...base, requestedRoot: "/work/other" })).toBe(
      "/work/other",
    );
    expect(
      resolveFilesPanelWorkspaceRootOverride({
        ...base,
        requestedRoot: "/work/current",
        requestedExecutionTargetId: "ssh:vps",
      }),
    ).toBe("/work/current");
    expect(resolveFilesPanelWorkspaceRootOverride({ ...base, requestedRoot: null })).toBe(null);
  });
});
