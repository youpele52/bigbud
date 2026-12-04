import { describe, expect, it } from "vitest";
import { Effect, Stream } from "effect";

import { workspaceFileChunks } from "./http.workspaceChunks.ts";
import { safeFilename } from "./http.workspaceDownload.ts";

const CHUNK_BYTES = 256 * 1024;

describe("workspace download response chunks", () => {
  it("reads large files in bounded chunks and preserves content", async () => {
    const source = new Uint8Array(CHUNK_BYTES * 2 + 19);
    source.forEach((_, index) => (source[index] = index % 251));
    const reads: Array<{ offset: number; maxBytes: number }> = [];
    const chunks = workspaceFileChunks({
      start: 0,
      length: source.byteLength,
      readRange: (offset, maxBytes) => {
        reads.push({ offset, maxBytes });
        return Effect.succeed({ bytes: source.slice(offset, offset + maxBytes) });
      },
    });

    const result = await Effect.runPromise(Stream.runCollect(chunks));
    const joined = new Uint8Array(source.byteLength);
    let offset = 0;
    for (const chunk of result) {
      joined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    expect(joined).toEqual(source);
    expect(reads).toEqual([
      { offset: 0, maxBytes: CHUNK_BYTES },
      { offset: CHUNK_BYTES, maxBytes: CHUNK_BYTES },
      { offset: CHUNK_BYTES * 2, maxBytes: 19 },
    ]);
  });

  it("propagates read failures and does not request subsequent chunks", async () => {
    const failure = new Error("read failed");
    const reads: number[] = [];
    const chunks = workspaceFileChunks({
      start: 0,
      length: CHUNK_BYTES * 3,
      readRange: (offset, maxBytes) => {
        reads.push(offset);
        return offset === 0
          ? Effect.succeed({ bytes: new Uint8Array(maxBytes) })
          : Effect.fail(failure);
      },
    });
    await expect(Effect.runPromise(Stream.runCollect(chunks))).rejects.toThrow("read failed");
    expect(reads).toEqual([0, CHUNK_BYTES]);
  });

  it.each([0, 5])(
    "rejects an invalid %i-byte reply instead of hanging or oversending",
    async (size) => {
      const chunks = workspaceFileChunks({
        start: 17,
        length: 4,
        readRange: () => Effect.succeed({ bytes: new Uint8Array(size) }),
      });
      await expect(Effect.runPromise(Stream.runDrain(chunks))).rejects.toThrow(
        "invalid chunk length",
      );
    },
  );

  it("handles empty files without issuing a range read", async () => {
    const chunks = workspaceFileChunks({
      start: 0,
      length: 0,
      readRange: () => Effect.die("unexpected read"),
    });
    expect(Array.from(await Effect.runPromise(Stream.runCollect(chunks)))).toEqual([]);
  });

  it("sanitizes attachment filenames for the quoted disposition value", () => {
    expect(safeFilename('bad\r\n"name\\.txt')).toBe("bad___name_.txt");
  });
});
