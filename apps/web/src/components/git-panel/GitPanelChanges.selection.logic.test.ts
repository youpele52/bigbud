import { describe, expect, it } from "vitest";

import { resolveChangedFilePath } from "./GitPanelChanges.selection.logic";

const files = [
  { path: "src/a.ts", insertions: 1, deletions: 0 },
  { path: "src/b.ts", insertions: 0, deletions: 2 },
];

describe("resolveChangedFilePath", () => {
  it("previews the first changed file when nothing is picked", () => {
    expect(resolveChangedFilePath({ files, selectedPath: null })).toBe("src/a.ts");
  });

  it("keeps the user's pick while it is still changed", () => {
    expect(resolveChangedFilePath({ files, selectedPath: "src/b.ts" })).toBe("src/b.ts");
  });

  it("falls back to the first file when the pick disappeared", () => {
    expect(resolveChangedFilePath({ files, selectedPath: "src/gone.ts" })).toBe("src/a.ts");
  });

  it("selects nothing for an empty or unknown tree", () => {
    expect(resolveChangedFilePath({ files: [], selectedPath: "src/a.ts" })).toBeNull();
    expect(resolveChangedFilePath({ files: undefined, selectedPath: null })).toBeNull();
  });
});
