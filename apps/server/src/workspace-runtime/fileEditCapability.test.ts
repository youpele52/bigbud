import { describe, expect, it } from "vitest";

import {
  FILE_EDIT_MAX_BYTES,
  hostWriteAccessReadOnly,
  isEditableRelativePath,
  localBackendFileEdit,
} from "./fileEditCapability.ts";

describe("local backend file edit capability", () => {
  it.each([undefined, "local"])("supports guarded saves for %s", (executionTargetId) => {
    expect(localBackendFileEdit(executionTargetId)).toEqual({
      mode: "guarded",
      maxBytes: FILE_EDIT_MAX_BYTES,
    });
  });

  it("keeps legacy direct SSH read only until the Rust SSH owner supports guarded writes", () => {
    expect(localBackendFileEdit("ssh:host=dev&transport=direct-ssh")).toEqual({
      mode: "readOnly",
      maxBytes: 0,
      reason: "directSshPendingOwner",
    });
  });

  it("reports other remote targets as unsupported", () => {
    expect(localBackendFileEdit("wsl:Ubuntu")).toMatchObject({
      mode: "readOnly",
      reason: "unsupportedTarget",
    });
  });
});

describe("editable names (D10)", () => {
  it.each([
    "My Notes ü — $(x).txt",
    'it\'s "quoted" `id`; rm -rf x && y',
    "dir with space/line\nbreak.txt",
    "-leading-dash",
    "😀 emoji/café.txt",
    "café.txt",
    ".bigbud",
    "x.bigbud-y",
    "雪".repeat(85),
  ])("accepts %j", (path) => {
    expect(isEditableRelativePath(path)).toBe(true);
  });

  it.each([
    "",
    "/abs",
    "a//b",
    "a/",
    "./a",
    "a/../b",
    "a\0b",
    "back\\slash",
    ".bigbud-lock-0",
    "dir/.BIGBUD-edit-1",
    ".BigBud-x/file",
    "a".repeat(256),
    `${"雪".repeat(85)}a`,
    "lone \uD800 surrogate",
    Array.from({ length: 2048 }, () => "ab").join("/"),
  ])("refuses %j", (path) => {
    expect(isEditableRelativePath(path)).toBe(false);
  });
});

describe("host write access (E4a)", () => {
  it("prefers the file's own verdict, then its folder's", () => {
    expect(hostWriteAccessReadOnly({ fileWritable: false, folderWritable: false })).toEqual({
      mode: "readOnly",
      maxBytes: 0,
      reason: "fileNotWritable",
    });
    expect(hostWriteAccessReadOnly({ fileWritable: true, folderWritable: false })).toMatchObject({
      reason: "folderNotWritable",
    });
  });

  it("claims nothing when the host is writable or did not say", () => {
    expect(hostWriteAccessReadOnly({ fileWritable: true, folderWritable: true })).toBeUndefined();
    expect(hostWriteAccessReadOnly({})).toBeUndefined();
  });
});
