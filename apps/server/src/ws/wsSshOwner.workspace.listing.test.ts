import { describe, expect, it } from "vitest";

import { isPathInIgnoredDirectory } from "../workspace/Layers/WorkspaceEntriesSearch.ts";
import { projectDirectoryEntries } from "./wsSshOwner.workspace.listing.ts";

describe("Direct SSH transfer-stage listing", () => {
  it("filters internal stage paths from workspace search indexes", () => {
    expect(isPathInIgnoredDirectory("project/.bigbud-xfer-id/file", new Set())).toBe(true);
    expect(isPathInIgnoredDirectory("project/.bigbud-upload-id.payload", new Set())).toBe(true);
    expect(isPathInIgnoredDirectory("project/.xfer-root-0123456789abcdef01234567", new Set())).toBe(
      true,
    );
    expect(isPathInIgnoredDirectory("project/ordinary.txt", new Set())).toBe(false);
  });

  it("hides internal stage entries at every workspace depth", () => {
    const entries = [
      { name: ".bigbud-xfer-0123456789abcdef0123456789abcdef", directory: true },
      { name: ".bigbud-upload-0123456789abcdef.payload", directory: false },
      { name: ".xfer-root-0123456789abcdef01234567", directory: false },
      { name: "visible.txt", directory: false },
    ];
    expect(projectDirectoryEntries("", entries as never).map((entry) => entry.path)).toEqual([
      "visible.txt",
    ]);
    expect(
      projectDirectoryEntries("project/.bigbud-xfer-0123456789abcdef0123456789abcdef", [
        { name: "payload", directory: false },
      ] as never),
    ).toEqual([]);
  });
});
