import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  FULL_READ_MAX_ATTEMPTS,
  FULL_READ_RETRY_BACKOFF_MS,
  FULL_READ_TEXT_DELIVERY_MAX_BYTES,
  FullReadChangedSignal,
  readFullFile,
  WorkspaceFileChangedDuringReadError,
  type FullReadPort,
} from "./WorkspaceFileFullRead.ts";

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const text = (length: number) => Uint8Array.from({ length }, (_, index) => 0x61 + (index % 26));

interface FakeFile {
  bytes: Uint8Array;
  version: string;
}

/** A transport over an in-memory file; `digest` mode hashes on a separate step. */
function fakePort(
  file: FakeFile,
  options: {
    readonly partBytes?: number;
    readonly mode?: "final" | "digest";
    readonly beforePart?: (offset: number, attempt: number) => void;
    readonly hostSha?: (bytes: Uint8Array) => string;
  } = {},
) {
  const partBytes = options.partBytes ?? 4;
  const offsets: Array<[number, number]> = [];
  const port: FullReadPort = {
    partBytes,
    readPart: async ({ offset, attempt }) => {
      offsets.push([attempt, offset]);
      options.beforePart?.(offset, attempt);
      const bytes = file.bytes.slice(offset, offset + partBytes);
      const last = offset + bytes.byteLength >= file.bytes.byteLength;
      return {
        bytes,
        sizeBytes: file.bytes.byteLength,
        version: file.version,
        ...(offset === 0 ? { access: { fileWritable: true, folderWritable: false } } : {}),
        ...(options.mode !== "digest" && last
          ? { sha256: (options.hostSha ?? sha)(file.bytes) }
          : {}),
      };
    },
    ...(options.mode === "digest"
      ? {
          digest: async ({ offset, length }: { offset: number; length: number }) => ({
            sha256: (options.hostSha ?? sha)(file.bytes.subarray(offset, offset + length)),
            sizeBytes: file.bytes.byteLength,
            version: file.version,
          }),
        }
      : {}),
  };
  return { port, offsets };
}

describe("E4b chunked full read", () => {
  it("assembles every part boundary exactly and verifies the host hash", async () => {
    for (const length of [0, 1, 3, 4, 5, 8, 9, 13]) {
      for (const mode of ["final", "digest"] as const) {
        const file = { bytes: text(length), version: "v1" };
        const { port, offsets } = fakePort(file, { mode });
        const outcome = await readFullFile(port, { maxBytes: 100 });
        expect(outcome, `${length} ${mode}`).toMatchObject({
          kind: "complete",
          bytes: file.bytes,
          sha256: sha(file.bytes),
          access: { fileWritable: true, folderWritable: false },
        });
        expect(offsets.map(([, offset]) => offset)).toEqual(
          Array.from({ length: Math.max(1, Math.ceil(length / 4)) }, (_, index) => index * 4),
        );
      }
    }
  });

  it("restarts when the version moves between parts, then succeeds", async () => {
    const file = { bytes: text(12), version: "v1" };
    const { port, offsets } = fakePort(file, {
      beforePart: (offset, attempt) => {
        if (attempt === 1 && offset === 8) file.version = "v2";
      },
    });
    const outcome = await readFullFile(port, { maxBytes: 100 });
    expect(outcome.kind).toBe("complete");
    expect(offsets.filter(([attempt]) => attempt === 2).map(([, offset]) => offset)).toEqual([
      0, 4, 8,
    ]);
  });

  it("restarts when the host hash differs, bounded, then shows the latest start read only", async () => {
    const file = { bytes: text(9), version: "v1" };
    const { port, offsets } = fakePort(file, { mode: "digest", hostSha: () => "0".repeat(64) });
    const started = performance.now();
    await expect(readFullFile(port, { maxBytes: 100 })).resolves.toEqual({
      kind: "changing",
      head: text(4),
      sizeBytes: 9,
      access: { fileWritable: true, folderWritable: false },
    });
    expect(new Set(offsets.map(([attempt]) => attempt)).size).toBe(FULL_READ_MAX_ATTEMPTS);
    // A short backoff before each restart lets a writer mid-burst settle.
    expect(performance.now() - started).toBeGreaterThanOrEqual(3 * FULL_READ_RETRY_BACKOFF_MS - 20);
  });

  it("fails typed when every first part was refused as changed", async () => {
    const { port } = fakePort(
      { bytes: text(9), version: "v1" },
      {
        beforePart: () => {
          throw new FullReadChangedSignal();
        },
      },
    );
    await expect(readFullFile(port, { maxBytes: 100 })).rejects.toBeInstanceOf(
      WorkspaceFileChangedDuringReadError,
    );
  });

  it("restarts on a transport's changed signal but surfaces any other error at once", async () => {
    const file = { bytes: text(9), version: "v1" };
    let refused = false;
    const { port } = fakePort(file, {
      beforePart: (offset) => {
        if (offset === 4 && !refused) {
          refused = true;
          throw new FullReadChangedSignal();
        }
      },
    });
    await expect(readFullFile(port, { maxBytes: 100 })).resolves.toMatchObject({
      kind: "complete",
    });
    const failing = fakePort(file, {
      beforePart: (offset) => {
        if (offset === 4) throw new Error("transport lost");
      },
    });
    await expect(readFullFile(failing.port, { maxBytes: 100 })).rejects.toThrow("transport lost");
    expect(failing.offsets).toHaveLength(2);
  });

  it("reads only the first part of a file above the cap, or of a binary file", async () => {
    const large = fakePort({ bytes: text(20), version: "v1" });
    await expect(readFullFile(large.port, { maxBytes: 10 })).resolves.toEqual({
      kind: "tooLarge",
      head: text(4),
      sizeBytes: 20,
      limitBytes: 10,
      access: { fileWritable: true, folderWritable: false },
    });
    expect(large.offsets).toEqual([[1, 0]]);
    const binary = fakePort({ bytes: Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 1, 2), version: "v" });
    await expect(readFullFile(binary.port, { maxBytes: 100 })).resolves.toMatchObject({
      kind: "binary",
      sizeBytes: 6,
    });
    expect(binary.offsets).toHaveLength(1);
  });

  it("names the text delivery limit when it is lower than the transport cap", async () => {
    const { port } = fakePort({ bytes: text(4), version: "v1" });
    const huge: FullReadPort = {
      ...port,
      readPart: async (input, signal) => ({
        ...(await port.readPart(input, signal)),
        sizeBytes: FULL_READ_TEXT_DELIVERY_MAX_BYTES + 1,
      }),
    };
    await expect(readFullFile(huge, { maxBytes: 2 ** 40 })).resolves.toMatchObject({
      kind: "tooLarge",
      limitBytes: FULL_READ_TEXT_DELIVERY_MAX_BYTES,
    });
  });

  it("stops between parts once its signal is aborted", async () => {
    const controller = new AbortController();
    const { port, offsets } = fakePort(
      { bytes: text(40), version: "v1" },
      {
        beforePart: (offset) => {
          if (offset === 8) controller.abort(new Error("closed"));
        },
      },
    );
    await expect(readFullFile(port, { maxBytes: 100, signal: controller.signal })).rejects.toThrow(
      "closed",
    );
    expect(offsets.map(([, offset]) => offset)).toEqual([0, 4, 8]);
  });
});
