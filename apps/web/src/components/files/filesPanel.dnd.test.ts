import { describe, expect, it, vi } from "vitest";

import {
  BIGBUD_FILES_PANEL_DRAG_MIME,
  joinWorkspaceEntryPath,
  parseFilesPanelDragEntry,
  writeFilesPanelDragEntry,
} from "./filesPanel.dnd";

describe("writeFilesPanelDragEntry", () => {
  it("writes the shared entry payload and plain-text path as a copy", () => {
    const setData = vi.fn();
    const dataTransfer = { effectAllowed: "none", setData } as unknown as DataTransfer;

    writeFilesPanelDragEntry(dataTransfer, {
      name: "file.md",
      path: "/workspace/docs/file.md",
      entryKind: "file",
    });

    expect(dataTransfer.effectAllowed).toBe("copy");
    expect(setData).toHaveBeenNthCalledWith(
      1,
      BIGBUD_FILES_PANEL_DRAG_MIME,
      JSON.stringify({
        name: "file.md",
        path: "/workspace/docs/file.md",
        entryKind: "file",
      }),
    );
    expect(setData).toHaveBeenNthCalledWith(2, "text/plain", "/workspace/docs/file.md");
  });
});

describe("remote drag identity", () => {
  it("keeps remote paths out of external plain-text drag data", () => {
    const setData = vi.fn();
    const dataTransfer = { effectAllowed: "none", setData } as unknown as DataTransfer;

    writeFilesPanelDragEntry(dataTransfer, {
      name: "file.md",
      path: "/remote/project/file.md",
      entryKind: "file",
      executionTargetId: "remote-a",
      workspaceRoot: "/remote/project",
    });

    expect(dataTransfer.effectAllowed).toBe("copy");
    expect(setData).toHaveBeenCalledExactlyOnceWith(
      BIGBUD_FILES_PANEL_DRAG_MIME,
      JSON.stringify({
        name: "file.md",
        path: "/remote/project/file.md",
        entryKind: "file",
        executionTargetId: "remote-a",
        workspaceRoot: "/remote/project",
      }),
    );
    expect(setData).not.toHaveBeenCalledWith("text/plain", expect.anything());
  });
  it("round-trips remote identity while accepting legacy payloads", () => {
    const remote = {
      name: "file.md",
      path: "/remote/project/file.md",
      entryKind: "file" as const,
      executionTargetId: "remote-a",
      workspaceRoot: "/remote/project",
    };
    expect(parseFilesPanelDragEntry(JSON.stringify(remote))).toEqual(remote);
    expect(
      parseFilesPanelDragEntry(
        JSON.stringify({ name: "legacy", path: "/local/legacy", entryKind: "file" }),
      ),
    ).toEqual({ name: "legacy", path: "/local/legacy", entryKind: "file" });
  });
});

describe("drag path validation", () => {
  it.each(["src/file.ts", "", "C:relative", "/bad\0path"])(
    "rejects an unsafe path on write and parse: %s",
    (path) => {
      const entry = { name: "file.ts", path, entryKind: "file" as const };
      const setData = vi.fn();
      expect(writeFilesPanelDragEntry({ setData } as unknown as DataTransfer, entry)).toBe(false);
      expect(setData).not.toHaveBeenCalled();
      expect(parseFilesPanelDragEntry(JSON.stringify(entry))).toBeNull();
    },
  );

  it.each(["/other/project/file.ts", "C:\\project\\file.ts", "\\\\host\\share\\file.ts"])(
    "accepts an absolute source path: %s",
    (path) => {
      const entry = { name: "file.ts", path, entryKind: "file" as const };
      expect(parseFilesPanelDragEntry(JSON.stringify(entry))).toEqual(entry);
    },
  );
});

describe("joinWorkspaceEntryPath", () => {
  it("joins below a workspace at the filesystem root", () => {
    expect(joinWorkspaceEntryPath("/", "etc/hosts")).toBe("/etc/hosts");
    expect(joinWorkspaceEntryPath("/", "")).toBe("/");
  });

  it("joins a workspace root with a relative path", () => {
    expect(joinWorkspaceEntryPath("/Users/alice/project", "src/index.ts")).toBe(
      "/Users/alice/project/src/index.ts",
    );
  });

  it("collapses duplicate slashes from a trailing slash on the root", () => {
    expect(joinWorkspaceEntryPath("/Users/alice/project/", "src/index.ts")).toBe(
      "/Users/alice/project/src/index.ts",
    );
    expect(joinWorkspaceEntryPath("/Users/alice/project//", "src/index.ts")).toBe(
      "/Users/alice/project/src/index.ts",
    );
  });

  it("strips leading slashes from the relative path", () => {
    expect(joinWorkspaceEntryPath("/Users/alice/project", "/src/index.ts")).toBe(
      "/Users/alice/project/src/index.ts",
    );
    expect(joinWorkspaceEntryPath("/Users/alice/project", "////src/index.ts")).toBe(
      "/Users/alice/project/src/index.ts",
    );
  });

  it("handles nested relative paths", () => {
    expect(joinWorkspaceEntryPath("/Users/alice/G Drive/Apply/Resumes", "index.html")).toBe(
      "/Users/alice/G Drive/Apply/Resumes/index.html",
    );
    expect(joinWorkspaceEntryPath("/Users/alice/G Drive/Apply/Resumes", "sub/file.html")).toBe(
      "/Users/alice/G Drive/Apply/Resumes/sub/file.html",
    );
  });

  it("returns the root unchanged when the relative path is empty", () => {
    expect(joinWorkspaceEntryPath("/Users/alice/project", "")).toBe("/Users/alice/project");
    expect(joinWorkspaceEntryPath("/Users/alice/project/", "")).toBe("/Users/alice/project");
  });

  it("falls back to the relative path when the workspace root is missing", () => {
    expect(joinWorkspaceEntryPath(null, "src/index.ts")).toBe("src/index.ts");
    expect(joinWorkspaceEntryPath(undefined, "src/index.ts")).toBe("src/index.ts");
    expect(joinWorkspaceEntryPath("", "src/index.ts")).toBe("src/index.ts");
  });

  it("always returns an absolute path when the workspace root is absolute", () => {
    const result = joinWorkspaceEntryPath("/Users/alice/G Drive/Apply/Resumes", "index.html");
    expect(result.startsWith("/")).toBe(true);
    expect(result).toBe("/Users/alice/G Drive/Apply/Resumes/index.html");
  });
});

describe("workspace item identity", () => {
  const entry = { name: "Plan.md", path: "/state/notes/plan.md", entryKind: "file" };

  it("round-trips note identity and leaves plain entries without it", () => {
    const workspaceItem = { kind: "note", id: "note-1", projectId: null };
    expect(parseFilesPanelDragEntry(JSON.stringify({ ...entry, workspaceItem }))).toEqual({
      ...entry,
      workspaceItem,
    });
    expect(parseFilesPanelDragEntry(JSON.stringify(entry))).toEqual(entry);
  });

  it("drops malformed workspace item identity but keeps the path drop", () => {
    for (const workspaceItem of [
      { kind: "folder", id: "x", projectId: null },
      { kind: "note", id: "", projectId: null },
      { kind: "note", id: "   ", projectId: null },
      { kind: "note", id: "note-1" },
      { kind: "note", id: "x".repeat(256), projectId: null },
    ]) {
      expect(parseFilesPanelDragEntry(JSON.stringify({ ...entry, workspaceItem }))).toEqual(entry);
    }
  });

  it("decodes identity with the server contract (trimmed ids)", () => {
    const workspaceItem = { kind: "kanban-card", id: " card-1 ", projectId: " project-1 " };
    expect(
      parseFilesPanelDragEntry(JSON.stringify({ ...entry, workspaceItem }))?.workspaceItem,
    ).toEqual({ kind: "kanban-card", id: "card-1", projectId: "project-1" });
  });
});
