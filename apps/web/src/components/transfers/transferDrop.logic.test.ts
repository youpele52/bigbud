import { describe, expect, it } from "vitest";

import {
  REMOTE_TO_REMOTE_REFUSAL,
  routeTransferDrop,
  workspaceRelativePath,
} from "./transferDrop.logic";

describe("routeTransferDrop", () => {
  it("keeps legacy drags on the same-host path", () => {
    expect(routeTransferDrop({ destinationIsLocal: true })).toBe("same-host");
  });

  it("routes local sources dropped on remote folders to uploads", () => {
    expect(
      routeTransferDrop({ destinationExecutionTargetId: "remote-a", destinationIsLocal: false }),
    ).toBe("upload");
  });

  it("routes remote entries dropped on local folders to downloads", () => {
    expect(
      routeTransferDrop({
        sourceExecutionTargetId: "remote-a",
        destinationExecutionTargetId: "local",
        destinationIsLocal: true,
      }),
    ).toBe("download");
  });

  it("refuses remote-to-remote and exposes the specified copy", () => {
    expect(
      routeTransferDrop({
        sourceExecutionTargetId: "remote-a",
        destinationExecutionTargetId: "remote-b",
        destinationIsLocal: false,
      }),
    ).toBe("refuse");
    expect(REMOTE_TO_REMOTE_REFUSAL).toBe(
      "Copying between two remote workspaces isn't supported yet. Download it first, then upload.",
    );
  });

  it("resolves remote paths relative to their registered workspace root", () => {
    expect(workspaceRelativePath("/srv/project/", "/srv/project/docs/a.md")).toBe("docs/a.md");
    expect(workspaceRelativePath("/srv/project", "/srv/project-elsewhere/a.md")).toBeNull();
  });

  it("preserves same-target behavior", () => {
    expect(
      routeTransferDrop({
        sourceExecutionTargetId: "remote-a",
        destinationExecutionTargetId: "remote-a",
        destinationIsLocal: false,
      }),
    ).toBe("same-host");
  });
});
