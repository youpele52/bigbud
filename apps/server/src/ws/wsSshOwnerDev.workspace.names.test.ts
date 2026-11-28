import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vitest";

import type { SelectedGuardedWorkspaceWrite } from "./wsSshOwnerDev.workspace.guarded.ts";
import { failure, fixture, setup } from "./wsSshOwnerDev.workspace.fixture.ts";

const base = "a".repeat(64);
const resultSha256 = "b".repeat(64);
const text = { data: Uint8Array.of(65), sizeBytes: 1, truncated: false, sha256: base };

describe("Direct SSH names and host write access (E4a)", () => {
  it.each([
    "My Notes ü — $(x).txt",
    'it\'s "quoted" `id`; rm -rf x',
    "dir with space/line\nbreak.txt",
    "-leading-dash",
    "😀/café.txt",
  ])("previews and saves %j", async (relativePath) => {
    const apply = vi.fn<SelectedGuardedWorkspaceWrite["apply"]>();
    apply.mockResolvedValue({ kind: "saved", resultSha256 });
    const { runtime, readFile } = await setup({ apply });
    readFile.mockResolvedValue({ ...text, fileWritable: true, folderWritable: true });
    const input = { ...fixture, relativePath };
    expect(await Effect.runPromise(runtime.files.readFilePreview(input))).toMatchObject({
      relativePath,
      edit: { mode: "guarded" },
    });
    const save = { ...input, operationId: "op", contents: "B", expectedSha256: base };
    expect(await Effect.runPromise(runtime.files.writeFile(save))).toEqual({
      relativePath,
      resultSha256,
    });
    // The exact stored spelling reaches the owner: no trimming or Unicode normalisation.
    expect(apply.mock.calls[0]?.[0].relativePath).toBe(relativePath);
  });

  it("keeps reserved names read only and never dispatches them", async () => {
    const apply = vi.fn<SelectedGuardedWorkspaceWrite["apply"]>();
    const { runtime, readFile } = await setup({ apply });
    readFile.mockResolvedValue(text);
    const input = { ...fixture, relativePath: "docs/.BigBud-lock-1" };
    expect(await Effect.runPromise(runtime.files.readFilePreview(input))).toMatchObject({
      edit: { mode: "readOnly", reason: "unsupportedTarget" },
    });
    await failure(
      runtime.files.writeFile({ ...input, operationId: "op", contents: "B", expectedSha256: base }),
    );
    expect(apply).not.toHaveBeenCalled();
  });

  it.each([
    [{ fileWritable: false, folderWritable: true }, "fileNotWritable"],
    [{ fileWritable: false, folderWritable: false }, "fileNotWritable"],
    [{ fileWritable: true, folderWritable: false }, "folderNotWritable"],
  ] as const)("reports the host's verdict %j as %s", async (access, reason) => {
    const { runtime, readFile } = await setup({ apply: vi.fn() });
    readFile.mockResolvedValue({ ...text, ...access });
    expect(
      await Effect.runPromise(
        runtime.files.readFilePreview({ ...fixture, relativePath: "note.txt" }),
      ),
    ).toMatchObject({ edit: { mode: "readOnly", maxBytes: 0, reason } });
  });

  it("lists an undecodable name escaped and read only, and never opens it", async () => {
    const { runtime, listDirectory, readFile } = await setup();
    listDirectory.mockResolvedValue({
      entries: [
        { name: "caf\\xE9.txt", directory: false, nameNotUtf8: true },
        { name: "literal\\backslash", directory: false },
        { name: "plain.txt", directory: false },
      ],
      truncated: false,
    });
    expect(await Effect.runPromise(runtime.files.listDirectory(fixture))).toEqual({
      entries: [
        { path: "caf\\xE9.txt", kind: "file", nameNotUtf8: true },
        { path: "plain.txt", kind: "file" },
      ],
    });
    await failure(runtime.files.readFilePreview({ ...fixture, relativePath: "caf\\xE9.txt" }));
    expect(readFile).not.toHaveBeenCalled();
  });
});
