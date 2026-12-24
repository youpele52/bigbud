import { describe, expect, it } from "vitest";

import { projectReferenceLocationLabel } from "./ProjectReferenceLocationBadge";

describe("projectReferenceLocationLabel", () => {
  it("labels projects by their workspace execution target", () => {
    expect(projectReferenceLocationLabel({})).toBe("Local");
    expect(projectReferenceLocationLabel({ executionTargetId: "local" as never })).toBe("Local");
    expect(projectReferenceLocationLabel({ executionTargetId: "ssh:dev@host" as never })).toBe(
      "Remote",
    );
    expect(
      projectReferenceLocationLabel({
        executionTargetId: "local" as never,
        workspaceExecutionTargetId: "ssh:dev@host" as never,
      }),
    ).toBe("Remote");
  });

  it("returns null for a project this window does not know", () => {
    expect(projectReferenceLocationLabel(undefined)).toBeNull();
  });
});
