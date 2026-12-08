import { ThreadId } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import {
  isValidWorkspaceRelativePath,
  isWorkspaceCheckpointRef,
  isWorkspaceCheckpointRefForCwd,
  workspaceCheckpointBaselineRef,
  workspaceCheckpointRefForThreadTurn,
} from "./Utils.ts";

describe("isValidWorkspaceRelativePath", () => {
  it("accepts normal workspace-relative paths", () => {
    expect(isValidWorkspaceRelativePath("src/components/file.tsx")).toBe(true);
  });

  it.each([
    "",
    ".",
    "../outside",
    "src/../../outside",
    "/absolute",
    "C:\\absolute",
    ".git/config",
    "src/.git/config",
  ])("rejects unsafe path %s", (path) => {
    expect(isValidWorkspaceRelativePath(path)).toBe(false);
  });
});

describe("workspace-scoped turn checkpoint refs", () => {
  it("keeps turn and baseline refs separate for each checkout without exposing paths", () => {
    const threadId = ThreadId.makeUnsafe("checkpoint-thread");
    const main = workspaceCheckpointBaselineRef(threadId, "/repo/main");
    const feature = workspaceCheckpointBaselineRef(threadId, "/repo/feature");
    const featureTurn = workspaceCheckpointRefForThreadTurn(threadId, "/repo/feature", 3);

    expect(main).not.toBe(feature);
    expect(featureTurn).not.toContain("/repo/feature");
    expect(isWorkspaceCheckpointRef(featureTurn)).toBe(true);
    expect(isWorkspaceCheckpointRefForCwd(threadId, "/repo/feature", featureTurn)).toBe(true);
    expect(isWorkspaceCheckpointRefForCwd(threadId, "/repo/main", featureTurn)).toBe(false);
  });
});
