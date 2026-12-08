import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import {
  TRANSFER_BROWSER_UPLOAD_MAX_BYTES,
  TRANSFER_DIRECT_SSH_MAX_FILE_BYTES,
  TRANSFER_MAX_ENTRIES,
  TRANSFER_MAX_FILES_IN_FLIGHT,
  TRANSFER_MAX_TOTAL_BYTES,
  TRANSFER_UPLOAD_PART_BYTES,
} from "./transfer.limits";
import {
  BrowserUploadBeginInput,
  TransferControlInput,
  TransferRemoveFilesInput,
  TransferStartInput,
  TransferUploadPartInput,
} from "./transfer.rpc";
import {
  TransferActiveFile,
  TransferEndpoint,
  TransferGrant,
  TransferId,
  TransferPublished,
  TransferPublishedGrant,
  TransferSnapshot,
  TransferState,
} from "./transfer.schema";

const decodeId = Schema.decodeUnknownSync(TransferId);
const decodeEndpoint = Schema.decodeUnknownSync(TransferEndpoint);
const decodeTransferControl = Schema.decodeUnknownSync(TransferControlInput);
const decodeGrant = Schema.decodeUnknownSync(TransferGrant);
const decodeTransferStart = Schema.decodeUnknownSync(TransferStartInput);
const decodeRemoveFiles = Schema.decodeUnknownSync(TransferRemoveFilesInput);

const validGrant = {
  operation: "upload",
  direction: "upload",
  canonicalLocalPath: "/tmp/source",
  targetId: "target-1",
  expiryUnixMs: 1_800_000_000_000,
  nonce128: "ab".repeat(16),
  mac: "cd".repeat(32),
} as const;

describe("transfer contracts", () => {
  it("accepts optional authoritative kind and size metadata on published items", () => {
    const decodePublished = Schema.decodeUnknownSync(TransferPublished);
    const legacy = { sourcePath: "a", destinationPath: "/out/a", renamed: false };
    expect(decodePublished(legacy)).toEqual(legacy);
    for (const kind of ["file", "directory"] as const) {
      expect(decodePublished({ ...legacy, kind })).toEqual({ ...legacy, kind });
    }
    expect(() => decodePublished({ ...legacy, kind: "symlink" })).toThrow();
    expect(decodePublished({ ...legacy, sizeBytes: 0 })).toEqual({ ...legacy, sizeBytes: 0 });
    expect(decodePublished({ ...legacy, sizeBytes: 42 })).toEqual({ ...legacy, sizeBytes: 42 });
    expect(() => decodePublished({ ...legacy, sizeBytes: -1 })).toThrow();
    expect(() => decodePublished({ ...legacy, sizeBytes: 1.5 })).toThrow();
  });

  it("accepts exactly 128-bit hexadecimal transfer ids", () => {
    expect(decodeId("ab".repeat(16))).toBe("ab".repeat(16));
    expect(() => decodeId("ab".repeat(15))).toThrow();
    expect(() => decodeId("g0".repeat(16))).toThrow();
  });

  it("accepts a valid transfer id or all for transfer controls", () => {
    expect(decodeTransferControl({ transferId: "ab".repeat(16) })).toEqual({
      transferId: "ab".repeat(16),
    });
    expect(decodeTransferControl({ transferId: "all" })).toEqual({ transferId: "all" });
    expect(() => decodeTransferControl({ transferId: "invalid" })).toThrow();
  });

  it("bounds grant-free browser upload metadata at the plan's 1 TiB cap", () => {
    const decodeBrowserBegin = Schema.decodeUnknownSync(BrowserUploadBeginInput);
    const valid = {
      filename: "report.pdf",
      size: TRANSFER_BROWSER_UPLOAD_MAX_BYTES,
      destination: {
        executionTargetId: "target-1",
        workspaceRoot: "/repo",
        relativePath: ".",
      },
      placement: "tree",
    };
    expect(decodeBrowserBegin(valid)).toEqual(valid);
    expect(() =>
      decodeBrowserBegin({ ...valid, size: TRANSFER_BROWSER_UPLOAD_MAX_BYTES + 1 }),
    ).toThrow();
    expect(() => decodeBrowserBegin({ ...valid, filename: "../escape" })).toThrow();
  });

  it("bounds upload chunk indexes, offsets, and canonical base64 payloads", () => {
    const decodePart = Schema.decodeUnknownSync(TransferUploadPartInput);
    const valid = { transferId: "ab".repeat(16), entryIndex: 0, offset: 0, data: "AQID" };
    expect(decodePart(valid)).toEqual(valid);
    for (const invalid of [
      { ...valid, entryIndex: -1 },
      { ...valid, entryIndex: 1.5 },
      { ...valid, offset: -1 },
      { ...valid, offset: Number.MAX_SAFE_INTEGER + 1 },
      { ...valid, data: "not base64!" },
      { ...valid, data: "" },
      { ...valid, data: "A".repeat(Math.ceil(TRANSFER_UPLOAD_PART_BYTES / 3) * 4) },
    ]) {
      expect(() => decodePart(invalid)).toThrow();
    }
  });

  it("accepts path-free route metadata on transfer snapshots", () => {
    const base = {
      transferId: "ab".repeat(16),
      state: "running",
      bytesDone: 0,
      bytesTotal: 0,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 0,
      warnings: [],
      published: [],
    };
    const decodeSnapshot = Schema.decodeUnknownSync(TransferSnapshot);
    expect(decodeSnapshot({ ...base, kind: "directSsh" }).kind).toBe("directSsh");
    expect(decodeSnapshot(base)).toEqual(base);
    expect(
      decodeSnapshot({ ...base, state: "done", completedAt: "2026-12-07T12:00:00.000Z" })
        .completedAt,
    ).toBe("2026-12-07T12:00:00.000Z");
    expect(() => decodeSnapshot({ ...base, completedAt: 123 })).toThrow();
    expect(() => decodeSnapshot({ ...base, kind: "ssh" })).toThrow();
  });

  it("bounds per-file snapshot detail to the in-flight window", () => {
    const active = {
      index: 1,
      relativePath: "docs/report.pdf",
      bytesDone: 10,
      bytesTotal: 20,
      savedByDelta: 4,
      state: "transferring",
    };
    expect(Schema.decodeUnknownSync(TransferActiveFile)(active)).toEqual(active);
    const snapshot = {
      transferId: "ab".repeat(16),
      state: "running",
      direction: "upload",
      executionTargetId: "ssh:host=box",
      bytesDone: 10,
      bytesTotal: 20,
      filesDone: 0,
      filesTotal: 5,
      savedByDelta: 4,
      warnings: [],
      published: [],
      activeFiles: Array.from({ length: TRANSFER_MAX_FILES_IN_FLIGHT + 1 }, (_, index) => ({
        ...active,
        index,
      })),
    };
    expect(() => Schema.decodeUnknownSync(TransferSnapshot)(snapshot)).toThrow();
  });

  it("decodes ephemeral published-output grants with canonical MAC fields", () => {
    const decodePublishedGrant = Schema.decodeUnknownSync(TransferPublishedGrant);
    const grant = {
      transferId: "ab".repeat(16),
      canonicalLocalPath: "/tmp/Downloads/a.txt",
      destinationRoot: "/tmp/Downloads",
      expiryUnixMs: 1_800_000_000_000,
      nonce128: "cd".repeat(16),
      mac: "ef".repeat(32),
    };
    expect(decodePublishedGrant(grant)).toEqual(grant);
    expect(() => decodePublishedGrant({ ...grant, mac: "EF".repeat(32) })).toThrow();
  });

  it("accepts correctly shaped one-use grants and rejects malformed fields", () => {
    expect(decodeGrant(validGrant)).toEqual(validGrant);
    for (const invalid of [
      { ...validGrant, operation: "delete" },
      { ...validGrant, direction: "removeHostFiles" },
      { ...validGrant, expiryUnixMs: Number.MAX_SAFE_INTEGER + 1 },
      { ...validGrant, expiryUnixMs: 1.5 },
      { ...validGrant, nonce128: "AB".repeat(16) },
      { ...validGrant, nonce128: "ab".repeat(15) },
      { ...validGrant, mac: "CD".repeat(32) },
      { ...validGrant, mac: "cd".repeat(31) },
    ]) {
      expect(() => decodeGrant(invalid)).toThrow();
    }
  });

  it("allows workspace-only starts without grants and validates supplied grants", () => {
    const workspaceStart = {
      sources: [
        {
          kind: "workspace",
          executionTargetId: "target-1",
          workspaceRoot: "/repo",
          relativePath: "src",
        },
      ],
      destination: {
        kind: "workspace",
        executionTargetId: "target-1",
        workspaceRoot: "/repo",
        relativePath: "out",
      },
      placement: "tree",
      sourceGrants: [],
    };
    expect(decodeTransferStart(workspaceStart)).toEqual(workspaceStart);
    expect(
      decodeTransferStart({ ...workspaceStart, sourceGrants: [validGrant] }).sourceGrants,
    ).toEqual([validGrant]);
    expect(() =>
      decodeTransferStart({ ...workspaceStart, sourceGrants: [{ ...validGrant, mac: "bad" }] }),
    ).toThrow();
    expect(() =>
      decodeTransferStart({
        ...workspaceStart,
        destinationGrant: { ...validGrant, nonce128: "bad" },
      }),
    ).toThrow();
  });

  it("requires a valid grant for remove-files inputs", () => {
    expect(decodeRemoveFiles({ targetId: "target-1", grant: validGrant })).toEqual({
      targetId: "target-1",
      grant: validGrant,
    });
    expect(() => decodeRemoveFiles({ targetId: "target-1" })).toThrow();
    expect(() =>
      decodeRemoveFiles({ targetId: "target-1", grant: { ...validGrant, operation: "bad" } }),
    ).toThrow();
  });

  it("defines the current bounded transfer limits", () => {
    expect(TRANSFER_MAX_ENTRIES).toBe(100_000);
    expect(TRANSFER_MAX_TOTAL_BYTES).toBe(1024 ** 4);
    expect(TRANSFER_DIRECT_SSH_MAX_FILE_BYTES).toBe(256 * 1024 * 1024);
  });

  it("decodes local and workspace endpoints and rejects unknown variants", () => {
    expect(decodeEndpoint({ kind: "local", path: "/tmp/source" })).toEqual({
      kind: "local",
      path: "/tmp/source",
    });
    expect(
      decodeEndpoint({
        kind: "workspace",
        executionTargetId: "target-1",
        workspaceRoot: "/repo",
        relativePath: "src",
      }),
    ).toEqual({
      kind: "workspace",
      executionTargetId: "target-1",
      workspaceRoot: "/repo",
      relativePath: "src",
    });
    expect(() => decodeEndpoint({ kind: "remote", path: "/tmp" })).toThrow();
    expect(Schema.decodeUnknownSync(TransferState)("outcomeUnknown")).toBe("outcomeUnknown");
  });
});
