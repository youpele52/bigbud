import { describe, expect, it } from "vitest";

import { normalizeRecentFolders, recentFolderId } from "./filesPanel.recentFolders";

describe("recent folder entries", () => {
  it("migrates path-only records using their persisted workspace root and target", () => {
    expect(
      normalizeRecentFolders({
        "project:project-a:/repo::ssh:dev": ["src", ""],
        "isolated:thread-1::local": ["ignored"],
      }),
    ).toEqual({
      "project:project-a:/repo::ssh:dev": [
        { root: "/repo", path: "src", executionTargetId: "ssh:dev" },
        { root: "/repo", path: "", executionTargetId: "ssh:dev" },
      ],
    });
  });

  it("preserves folders with the same relative path on different roots or targets", () => {
    const folders = [
      { root: "/repo-a", path: "src", executionTargetId: "local" },
      { root: "/repo-b", path: "src", executionTargetId: "local" },
      { root: "/repo-a", path: "src", executionTargetId: "ssh:dev" },
    ];
    expect(new Set(folders.map(recentFolderId)).size).toBe(3);
    expect(normalizeRecentFolders({ owner: folders })).toEqual({ owner: folders });
  });
});
