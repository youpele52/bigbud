import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { ProjectEntry, ProjectReadFilePreviewResult } from "./project";

const preview = {
  relativePath: "notes.txt",
  contents: "hello",
  sizeBytes: 5,
  truncated: false,
};

describe("file edit read-only reasons (E4a)", () => {
  it.each(["nameNotUtf8", "fileNotWritable", "folderNotWritable"] as const)(
    "accepts %s",
    (reason) => {
      expect(
        Schema.decodeUnknownSync(ProjectReadFilePreviewResult)({
          ...preview,
          edit: { mode: "readOnly", maxBytes: 0, reason },
        }).edit?.reason,
      ).toBe(reason);
    },
  );

  it("rejects an unknown reason", () => {
    expect(() =>
      Schema.decodeUnknownSync(ProjectReadFilePreviewResult)({
        ...preview,
        edit: { mode: "readOnly", maxBytes: 0, reason: "hardLinked" },
      }),
    ).toThrow();
  });
});

describe("project entries with undecodable names", () => {
  it("carries the escaped name and its flag", () => {
    expect(
      Schema.decodeUnknownSync(ProjectEntry)({
        path: "docs/caf\\xE9.txt",
        kind: "file",
        parentPath: "docs",
        nameNotUtf8: true,
      }),
    ).toEqual({ path: "docs/caf\\xE9.txt", kind: "file", parentPath: "docs", nameNotUtf8: true });
  });

  it("keeps older entries without the flag", () => {
    expect(
      Schema.decodeUnknownSync(ProjectEntry)({ path: "a b.txt", kind: "file" }).nameNotUtf8,
    ).toBeUndefined();
  });
});
