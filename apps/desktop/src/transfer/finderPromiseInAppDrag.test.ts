import { describe, expect, it } from "vitest";

import { finderPromiseInAppDragData } from "./finderPromiseInAppDrag";

const item = { target: "ssh:fixture", name: "note.txt", kind: "file" } as const;

describe("in-app data on a Finder file-promise drag", () => {
  it("rebuilds the Files panel entry of the dragged item", () => {
    const data = finderPromiseInAppDragData({
      ...item,
      inApp: { path: "/root/docs/note.txt", workspaceRoot: "/root", name: "ignored.txt" },
    });
    expect(data?.mimeType).toBe("application/x-bigbud-files-panel-entry");
    expect(JSON.parse(data!.value)).toEqual({
      name: "note.txt",
      path: "/root/docs/note.txt",
      entryKind: "file",
      executionTargetId: "ssh:fixture",
      workspaceRoot: "/root",
    });
  });

  it("describes a folder at the filesystem root", () => {
    const data = finderPromiseInAppDragData({
      target: "ssh:fixture",
      name: ".npm",
      kind: "directory",
      inApp: { path: "/.npm", workspaceRoot: "/" },
    });
    expect(JSON.parse(data!.value)).toMatchObject({ path: "/.npm", entryKind: "directory" });
  });

  it("accepts a workspace root written with a trailing slash", () => {
    const data = finderPromiseInAppDragData({
      ...item,
      inApp: { path: "/root/docs/note.txt", workspaceRoot: "/root/" },
    });
    expect(JSON.parse(data!.value)).toMatchObject({ workspaceRoot: "/root/" });
  });

  it("leaves out an entry too large for the native drag, which then serves Finder only", () => {
    // Each quote is one byte in the path but two once JSON escapes it.
    const root = `/${'"'.repeat(4050)}`;
    const folder = `${root}/${'"'.repeat(30)}`;
    expect(
      finderPromiseInAppDragData({
        ...item,
        target: `ssh:${"h".repeat(400)}`,
        inApp: { path: `${folder}/note.txt`, workspaceRoot: root },
      }),
    ).toBeUndefined();
  });

  it("adds nothing when the renderer sent no in-app data", () => {
    expect(finderPromiseInAppDragData({ ...item, inApp: undefined })).toBeUndefined();
  });

  it.each([
    ["a null payload", null],
    ["a non-object payload", "/root/note.txt"],
    ["a missing workspace root", { path: "/root/note.txt" }],
    ["a relative path", { path: "docs/note.txt", workspaceRoot: "/root" }],
    ["a relative workspace root", { path: "/root/note.txt", workspaceRoot: "root" }],
    ["another item's path", { path: "/root/other.txt", workspaceRoot: "/root" }],
    ["a name that is only a suffix", { path: "/root/my-note.txt", workspaceRoot: "/root" }],
    ["a control character", { path: "/root/a\n/note.txt", workspaceRoot: "/root" }],
    ["an oversized path", { path: `/${"a".repeat(5000)}/note.txt`, workspaceRoot: "/root" }],
    ["a path outside the workspace root", { path: "/other/note.txt", workspaceRoot: "/root" }],
    [
      "a sibling that shares the root's prefix",
      { path: "/root2/note.txt", workspaceRoot: "/root" },
    ],
    ["the workspace root itself", { path: "/note.txt", workspaceRoot: "/note.txt" }],
    ["a traversal out of the root", { path: "/root/../etc/note.txt", workspaceRoot: "/root" }],
    ["a dot segment", { path: "/root/./note.txt", workspaceRoot: "/root" }],
    ["an empty segment", { path: "/root//note.txt", workspaceRoot: "/root" }],
    ["a traversal in the workspace root", { path: "/a/../b/note.txt", workspaceRoot: "/a/../b" }],
    ["an empty segment in the workspace root", { path: "/a//b/note.txt", workspaceRoot: "/a//b" }],
  ])("refuses %s", (_label, inApp) => {
    expect(finderPromiseInAppDragData({ ...item, inApp })).toBeNull();
  });
});
