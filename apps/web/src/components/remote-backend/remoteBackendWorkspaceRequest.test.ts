import { describe, expect, it } from "vitest";

import {
  parseRequestedWorkspacePath,
  readRequestedWorkspacePath,
} from "./remoteBackendWorkspaceRequest";

describe("requested remote backend workspace", () => {
  it("reads the shell's workspace query value", () => {
    expect(readRequestedWorkspacePath("?backend=rb-1&workspace=%2Fsrv%2Fmy%20app")).toBe(
      "/srv/my app",
    );
    expect(readRequestedWorkspacePath("?backend=rb-1")).toBeNull();
  });

  it("refuses relative, oversized or control-character paths", () => {
    expect(parseRequestedWorkspacePath("srv/app")).toBeNull();
    expect(parseRequestedWorkspacePath("/srv/a\nb")).toBeNull();
    expect(parseRequestedWorkspacePath(`/${"a".repeat(4096)}`)).toBeNull();
    expect(parseRequestedWorkspacePath("/srv/app")).toBe("/srv/app");
  });
});
