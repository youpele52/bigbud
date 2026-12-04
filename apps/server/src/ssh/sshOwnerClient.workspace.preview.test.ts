import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { guardedPreview } from "../ws/wsSshOwner.workspace.guarded.ts";
import {
  DIRECT_SSH_FULL_READ_MAX_BYTES,
  FULL_READ_TEXT_DELIVERY_MAX_BYTES,
} from "../workspace/WorkspaceFileFullRead.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.client.ts";
import type { SshOwnerClientWorkspaceClient } from "./sshOwnerClient.client.workspace.ts";
import type { SshOwnerClientWorkspaceReadInput } from "./sshOwnerClient.codec.workspace.ts";
import { PROOF_FILE_CHUNK_BYTES } from "./sshOwnerClient.codec.workspace.read.ts";
import {
  HASH_TOOL_UNAVAILABLE,
  READ_TIMED_OUT,
  readOwnerFilePreview,
} from "./sshOwnerClient.workspace.preview.ts";

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const input = { executionTargetId: "ssh:dev", cwd: "/home/dev/project", relativePath: "a.txt" };
// BOM-less UTF-16LE, mostly ASCII (NUL parity needs the high zero bytes).
const UTF16_TEXT = "hello, world: こんにちは\n";
const UTF16 = new Uint8Array(
  new Uint16Array(Array.from(UTF16_TEXT, (c) => c.charCodeAt(0))).buffer,
);

/** An owner serving preview, chunk and digest like the Rust recipe, over `file`. */
function owner(
  file: { bytes: Uint8Array; sizeBytes?: number; version?: number },
  preview: () => Promise<unknown>,
  options: {
    readonly oldOwner?: boolean;
    /** Runs before each full-read step; may throw an owner refusal or change `file`. */
    readonly before?: (step: string) => void;
  } = {},
) {
  const kinds: string[] = [];
  const client = {
    async readSshOwnerWorkspaceFile(read: SshOwnerClientWorkspaceReadInput) {
      const step =
        read.kind === "chunk" || read.kind === "digest" ? `${read.kind}:${read.offset}` : read.kind;
      kinds.push(step);
      if (read.kind === "chunk" || read.kind === "digest") options.before?.(step);
      const sizeBytes = file.sizeBytes ?? file.bytes.byteLength;
      const version = {
        sizeBytes,
        modifiedUnixSeconds: file.version ?? 1,
        changedUnixSeconds: 2,
        inode: 3,
      };
      if (read.kind === "preview") return preview();
      if (options.oldOwner) throw new SshOwnerClientOwnerError("invalidOperands");
      if (read.kind === "digest")
        return {
          data: new Uint8Array(),
          sizeBytes,
          truncated: false,
          sha256: sha(file.bytes.subarray(read.offset, read.offset + read.length)),
          version,
        };
      if (read.kind !== "chunk") throw new Error("unexpected read");
      const data = file.bytes.slice(read.offset, read.offset + PROOF_FILE_CHUNK_BYTES);
      return {
        data,
        sizeBytes,
        truncated: read.offset + data.byteLength < sizeBytes,
        version,
        ...(read.offset === 0 ? { fileWritable: true, folderWritable: true } : {}),
      };
    },
  } as unknown as SshOwnerClientWorkspaceClient;
  return { client, kinds };
}

const tooLarge = () => Promise.reject(new SshOwnerClientOwnerError("workspaceFileTooLarge"));
const notUtf8 = () => Promise.reject(new SshOwnerClientOwnerError("workspaceReadFailed"));

describe("Direct SSH full read through the owner (E4b)", () => {
  it("keeps the single fast preview for a small UTF-8 file", async () => {
    const bytes = new TextEncoder().encode("﻿hi\n");
    const { client, kinds } = owner({ bytes }, async () => ({
      data: bytes,
      sizeBytes: bytes.byteLength,
      truncated: false,
      sha256: sha(bytes),
    }));
    await expect(readOwnerFilePreview(client, input)).resolves.toEqual({
      contents: "﻿hi\n",
      sizeBytes: bytes.byteLength,
      truncated: false,
      sha256: sha(bytes),
      textFormat: { encoding: "utf-8", bom: true, lineEnding: "lf", lossless: true },
    });
    expect(kinds).toEqual(["preview"]);
  });

  it("reads a file over the 5 MiB preview whole, in 1 MiB parts, verified by the digest", async () => {
    const bytes = new Uint8Array(6 * PROOF_FILE_CHUNK_BYTES + 1).fill(0x41);
    const { client, kinds } = owner({ bytes }, tooLarge);
    const read = await readOwnerFilePreview(client, input);
    expect(read).toMatchObject({
      sizeBytes: bytes.byteLength,
      truncated: false,
      sha256: sha(bytes),
    });
    expect(read.contents.length).toBe(bytes.byteLength);
    expect(read.edit).toBeUndefined();
    expect(kinds).toEqual([
      "preview",
      ...Array.from({ length: 7 }, (_, index) => `chunk:${index * PROOF_FILE_CHUNK_BYTES}`),
      "digest:0",
    ]);
    // The guarded save capability is kept with its limit: the app says "too large to save".
    const guarded = guardedPreview(
      { relativePath: "a.txt", ...read },
      { apply: async () => ({}) as never },
    );
    expect(guarded.edit).toEqual({ mode: "guarded", maxBytes: 512 * 1024 });
  });

  it("decodes BOM-less UTF-16 the preview refused; E4c leaves the save verdict to the lane", async () => {
    const { client } = owner({ bytes: UTF16 }, notUtf8);
    const preview = await readOwnerFilePreview(client, input);
    expect(preview).toMatchObject({
      contents: UTF16_TEXT,
      sha256: sha(UTF16),
      textFormat: { encoding: "utf-16le", bom: false, lossless: true },
    });
    // A lossless decode is no longer read only here: the patch-capable lane makes it editable,
    // an older owner keeps it read only (`guardedPreview`).
    expect(preview.edit).toBeUndefined();
    const lane = { apply: async () => ({}) as never };
    expect(guardedPreview({ relativePath: "a.txt", ...preview }, lane).edit).toMatchObject({
      mode: "readOnly",
      reason: "encodingNotSaveable",
    });
    const patchLane = { ...lane, patch: async () => ({}) as never };
    expect(guardedPreview({ relativePath: "a.txt", ...preview }, patchLane).edit).toEqual({
      mode: "guarded",
      maxBytes: 256 * 1024 * 1024,
      patch: true,
    });
  });

  it("shows only the start of a file over the 256 MiB cap", async () => {
    const bytes = new TextEncoder().encode("line one\nline two\n");
    const { client, kinds } = owner(
      { bytes, sizeBytes: DIRECT_SSH_FULL_READ_MAX_BYTES + 1 },
      tooLarge,
    );
    await expect(readOwnerFilePreview(client, input)).resolves.toMatchObject({
      contents: "line one\nline two\n",
      truncated: true,
      // The text delivery limit (128 MiB) is lower than the 256 MiB transport cap.
      edit: { mode: "readOnly", reason: "tooLarge", limitBytes: FULL_READ_TEXT_DELIVERY_MAX_BYTES },
    });
    expect(kinds).toEqual(["preview", "chunk:0"]);
  });

  it("an owner without the full-read steps keeps its preview's own refusal", async () => {
    const { client } = owner({ bytes: UTF16 }, notUtf8, { oldOwner: true });
    await expect(readOwnerFilePreview(client, input)).rejects.toMatchObject({
      code: "workspaceReadFailed",
    });
  });

  it("never turns another owner refusal into a full read", async () => {
    const { client, kinds } = owner({ bytes: UTF16 }, () =>
      Promise.reject(new SshOwnerClientOwnerError("workspacePathDenied")),
    );
    await expect(readOwnerFilePreview(client, input)).rejects.toMatchObject({
      code: "workspacePathDenied",
    });
    expect(kinds).toEqual(["preview"]);
  });
});

describe("Direct SSH full read: restarts, errors and segments (E4b review)", () => {
  const mib = PROOF_FILE_CHUNK_BYTES;
  const big = () => new Uint8Array(6 * mib + 1).fill(0x41);
  const changed = () => new SshOwnerClientOwnerError("workspaceFileChanged");

  it("restarts on a changed refusal from any step, the digest included", async () => {
    for (const refused of ["chunk:0", `chunk:${3 * mib}`, "digest:0"]) {
      let thrown = false;
      const { client, kinds } = owner({ bytes: big() }, tooLarge, {
        before: (step) => {
          if (step !== refused || thrown) return;
          thrown = true;
          throw changed();
        },
      });
      await expect(readOwnerFilePreview(client, input), refused).resolves.toMatchObject({
        truncated: false,
      });
      expect(
        kinds.filter((kind) => kind === "chunk:0"),
        refused,
      ).toHaveLength(2);
    }
  });

  it("reports a timeout or I/O failure as itself, never as a change to retry", async () => {
    for (const code of ["transportLost", "workspaceReadFailed"] as const) {
      const { client, kinds } = owner({ bytes: big() }, tooLarge, {
        before: (step) => {
          if (step === `chunk:${2 * mib}`) throw new SshOwnerClientOwnerError(code);
        },
      });
      await expect(readOwnerFilePreview(client, input)).rejects.toMatchObject({ code });
      expect(kinds.filter((kind) => kind === "chunk:0")).toHaveLength(1);
    }
  });

  it("names a part or digest step that timed out on the host", async () => {
    for (const stalled of [`chunk:${mib}`, "digest:0"]) {
      const { client, kinds } = owner({ bytes: big() }, tooLarge, {
        before: (step) => {
          if (step === stalled) throw new SshOwnerClientOwnerError("workspaceReadTimedOut");
        },
      });
      await expect(readOwnerFilePreview(client, input), stalled).rejects.toThrow(READ_TIMED_OUT);
      expect(kinds.filter((kind) => kind === "chunk:0")).toHaveLength(1);
    }
  });

  it("names a host without a SHA-256 tool", async () => {
    const { client } = owner({ bytes: big() }, tooLarge, {
      before: (step) => {
        if (step.startsWith("digest"))
          throw new SshOwnerClientOwnerError("workspaceHashToolUnavailable");
      },
    });
    await expect(readOwnerFilePreview(client, input)).rejects.toThrow(HASH_TOOL_UNAVAILABLE);
  });

  it("hashes a file over 32 MiB on the host in bounded segments", async () => {
    const bytes = new Uint8Array(33 * mib + 7).fill(0x42);
    const { client, kinds } = owner({ bytes }, tooLarge);
    await expect(readOwnerFilePreview(client, input)).resolves.toMatchObject({
      sha256: sha(bytes),
    });
    expect(kinds.filter((kind) => kind.startsWith("digest"))).toEqual([
      "digest:0",
      `digest:${32 * mib}`,
    ]);
  });

  it("opens a file that never holds still as the start of its latest version, read only", async () => {
    const file = { bytes: big(), version: 1 };
    const { client } = owner(file, tooLarge, {
      before: (step) => {
        // A log appended to between every part: each attempt sees another version.
        if (step === `chunk:${mib}`) file.version += 1;
      },
    });
    const read = await readOwnerFilePreview(client, input);
    expect(read).toMatchObject({
      truncated: true,
      edit: { mode: "readOnly", reason: "fileChanging" },
      textFormat: { encoding: "utf-8" },
    });
    expect(read.contents).toBe("A".repeat(mib));
  });

  it("opens a small file that grows under every part as its start, read only", async () => {
    // Under 1 MiB: every part 0 comes back shorter than the size `stat` reported.
    const bytes = new TextEncoder().encode("log line 1\nlog line 2\n");
    const { client, kinds } = owner({ bytes, sizeBytes: bytes.byteLength + 5 }, notUtf8);
    await expect(readOwnerFilePreview(client, input)).resolves.toMatchObject({
      contents: "log line 1\nlog line 2\n",
      truncated: true,
      edit: { mode: "readOnly", reason: "fileChanging" },
    });
    expect(kinds.filter((kind) => kind === "chunk:0")).toHaveLength(3);
  });

  it("never offers editing for a preview with a U+0000 past the sniffed 1 KiB", async () => {
    const bytes = new TextEncoder().encode(`${"a".repeat(2_000)}\0b`);
    const { client } = owner({ bytes }, async () => ({
      data: bytes,
      sizeBytes: bytes.byteLength,
      truncated: false,
      sha256: sha(bytes),
    }));
    const read = await readOwnerFilePreview(client, input);
    expect(read).toMatchObject({ contents: "", edit: { mode: "readOnly", reason: "binary" } });
    const guarded = guardedPreview(
      { relativePath: "a.txt", ...read },
      { apply: async () => ({}) as never },
    );
    expect(guarded.edit).toEqual({ mode: "readOnly", maxBytes: 0, reason: "binary" });
  });
});
