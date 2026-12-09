import { describe, expect, it } from "vitest";

import type {
  RemoteAgentTransferFrame,
  TransferEntry,
} from "../remote-agent/remoteAgentProtocol.transfer.ts";
import { preservePublishedMetadata, toPublished } from "./transferExecution.paths.ts";

const transferId = new Uint8Array(16);
const publishedResponse = (
  entries: ReadonlyArray<{ index: number; path: string }>,
): Extract<RemoteAgentTransferFrame, { type: "transferControlResponse" }> => ({
  type: "transferControlResponse",
  value: {
    requestId: "request",
    transferId,
    state: 4,
    published: entries.map(({ index, path }) => ({
      index,
      relativePath: new TextEncoder().encode(path),
      renamed: false,
    })),
    errorCode: "",
    errorMessage: "",
  },
});

const manifestEntry = (
  index: number,
  path: string,
  kind: number,
  size: number,
  skip = 0,
): TransferEntry => ({
  index,
  relativePath: new TextEncoder().encode(path),
  kind,
  size,
  mode: 0,
  mtimeNs: 0n,
  linkTarget: new Uint8Array(),
  skip,
});

describe("agent transfer publication metadata", () => {
  it("maps file bytes from the manifest without inferring directory totals", () => {
    const response = publishedResponse([
      { index: 0, path: "folder" },
      { index: 1, path: "folder/a.txt" },
      { index: 2, path: "folder/nested" },
      { index: 3, path: "folder/nested/b.txt" },
    ]);
    const entries = new Map([
      [0, manifestEntry(0, "folder", 2, 0)],
      [1, manifestEntry(1, "folder/a.txt", 1, 3)],
      [2, manifestEntry(2, "folder/nested", 2, 0)],
      [3, manifestEntry(3, "folder/nested/b.txt", 1, 4)],
    ]);

    expect(toPublished(response, "/out", new Map(), new Map(), entries)).toEqual([
      expect.objectContaining({ destinationPath: "/out/folder" }),
      expect.objectContaining({ destinationPath: "/out/folder/a.txt", sizeBytes: 3 }),
      expect.objectContaining({ destinationPath: "/out/folder/nested" }),
      expect.objectContaining({ destinationPath: "/out/folder/nested/b.txt", sizeBytes: 4 }),
    ]);
    expect(toPublished(response, "/out", new Map(), new Map(), entries)[0]).not.toHaveProperty(
      "sizeBytes",
    );
  });

  it("omits sizes when manifest entries were skipped or not published", () => {
    const response = publishedResponse([
      { index: 0, path: "folder" },
      { index: 1, path: "folder/good.txt" },
      { index: 2, path: "folder/skipped.txt" },
    ]);
    const entries = new Map([
      [0, manifestEntry(0, "folder", 2, 0)],
      [1, manifestEntry(1, "folder/good.txt", 1, 3)],
      [2, manifestEntry(2, "folder/skipped.txt", 1, 8, 4)],
      [3, manifestEntry(3, "folder/missing.txt", 1, 5)],
    ]);

    expect(toPublished(response, "/out", new Map(), new Map(), entries)).toEqual([
      expect.objectContaining({ destinationPath: "/out/folder" }),
      expect.objectContaining({ destinationPath: "/out/folder/good.txt", sizeBytes: 3 }),
      expect.objectContaining({ destinationPath: "/out/folder/skipped.txt" }),
    ]);
    expect(toPublished(response, "/out", new Map(), new Map(), entries)[0]).not.toHaveProperty(
      "sizeBytes",
    );
  });

  it("preserves saved size and path metadata during cold reconciliation", () => {
    const response = publishedResponse([{ index: 0, path: "file.txt" }]);
    const published = toPublished(response, "/out", new Map());

    expect(
      preservePublishedMetadata(published, [
        {
          sourcePath: "private/source.txt",
          destinationPath: "/out/file.txt",
          renamed: false,
          kind: "file",
          sizeBytes: 12,
        },
      ]),
    ).toEqual([
      {
        sourcePath: "private/source.txt",
        destinationPath: "/out/file.txt",
        renamed: false,
        kind: "file",
        sizeBytes: 12,
      },
    ]);
  });
});
