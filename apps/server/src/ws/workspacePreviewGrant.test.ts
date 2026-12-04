import { describe, expect, it } from "vitest";
import { issueWorkspacePreviewGrant, permitsWorkspacePreview } from "./workspacePreviewGrant.ts";

const now = 1_800_000_000_000;
const file = {
  executionTargetId: "ssh:host=fixture&transport=direct-ssh",
  cwd: "/home/me",
  relativePath: "Screenshots/one.png",
};

describe("explicit file preview grant", () => {
  it("can be reused for ranges of the same file, never another root, path or target", () => {
    const grant = issueWorkspacePreviewGrant(file, now);
    expect(permitsWorkspacePreview(file, grant, now)).toBe(true);
    expect(permitsWorkspacePreview(file, grant, now + 60_000)).toBe(true);
    for (const other of [
      { ...file, executionTargetId: "ssh:other" },
      { ...file, cwd: "/" },
      { ...file, relativePath: "Screenshots/two.png" },
    ]) {
      expect(permitsWorkspacePreview(other, grant, now)).toBe(false);
    }
    expect(permitsWorkspacePreview(file, null, now)).toBe(false);
    expect(permitsWorkspacePreview(file, grant, now + 15 * 60_000)).toBe(false);
    expect(permitsWorkspacePreview(file, grant + "0", now)).toBe(false);
  });
});
