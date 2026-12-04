import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { readWorkspaceFile, verifyWorkspaceFile } from "./sshOwnerClient.codec.workspaceFile.ts";

const data = Buffer.from("﻿café\r\n");
const digest = createHash("sha256").update(data).digest();

function reply(...digests: readonly Uint8Array[]) {
  const writer = new WireWriter();
  writer.fieldBytes(1, data);
  writer.fieldUint(2, data.byteLength);
  for (const value of digests) writer.fieldBytes(4, value);
  return writer.finish();
}

it("keeps legacy previews readable without a digest and exposes complete preview SHA-256", () => {
  const legacy = readWorkspaceFile(reply());
  expect(legacy.sha256).toBeUndefined();
  verifyWorkspaceFile({ kind: "preview" }, legacy);
  const preview = readWorkspaceFile(reply(digest));
  expect(preview.sha256).toBe(digest.toString("hex"));
  expect(Buffer.from(preview.data)).toEqual(data);
  verifyWorkspaceFile({ kind: "preview" }, preview);
  expect(() =>
    verifyWorkspaceFile({ kind: "range", offset: 0, maxBytes: data.length }, preview),
  ).toThrow();
});

it("rejects malformed or duplicate raw digests", () => {
  expect(() => readWorkspaceFile(reply(digest.subarray(1)))).toThrow();
  expect(() => readWorkspaceFile(reply(digest, digest))).toThrow();
});

it("decodes the host's write verdict for previews and refuses it on ranges (E4a)", () => {
  const writer = new WireWriter();
  writer.fieldBytes(1, data);
  writer.fieldUint(2, data.byteLength);
  writer.fieldOptionalBool(5, false);
  writer.fieldOptionalBool(6, true);
  const preview = readWorkspaceFile(writer.finish());
  expect(preview).toMatchObject({ fileWritable: false, folderWritable: true });
  verifyWorkspaceFile({ kind: "preview" }, preview);
  expect(() =>
    verifyWorkspaceFile({ kind: "range", offset: 0, maxBytes: data.length }, preview),
  ).toThrow();
  expect(readWorkspaceFile(reply())).not.toHaveProperty("fileWritable");
  const duplicate = new WireWriter();
  duplicate.fieldOptionalBool(5, true);
  duplicate.fieldOptionalBool(5, true);
  expect(() => readWorkspaceFile(duplicate.finish())).toThrow();
});

it("accepts only an owner-created socket on a stream-open reply", () => {
  const lease = Buffer.alloc(32, 0x7a);
  const writer = new WireWriter();
  writer.fieldString(8, "/tmp/bigbud-oc1-0123456789abcdef/s");
  const listening = readWorkspaceFile(writer.finish());
  verifyWorkspaceFile({ kind: "streamOpen", lease }, listening);
  expect(() => verifyWorkspaceFile({ kind: "streamClose", lease }, listening)).toThrow();
  expect(() => verifyWorkspaceFile({ kind: "preview" }, listening)).toThrow();
  const elsewhere = new WireWriter();
  elsewhere.fieldString(8, "/tmp/another-service");
  expect(() => readWorkspaceFile(elsewhere.finish())).toThrow();
});

function fullReadReply(fields: {
  readonly data?: Uint8Array;
  readonly sizeBytes: number;
  readonly truncated?: boolean;
  readonly sha256?: Uint8Array;
  readonly access?: boolean;
  readonly version?: boolean;
}) {
  const writer = new WireWriter();
  if (fields.data) writer.fieldBytes(1, fields.data);
  writer.fieldUint(2, fields.sizeBytes);
  writer.fieldBool(3, fields.truncated ?? false);
  if (fields.sha256) writer.fieldBytes(4, fields.sha256);
  if (fields.access) {
    writer.fieldOptionalBool(5, true);
    writer.fieldOptionalBool(6, false);
  }
  if (fields.version !== false) {
    const version = new WireWriter();
    version.fieldUint(1, fields.sizeBytes);
    version.fieldUint(2, 1_764_288_000);
    version.fieldUint(3, 1_764_288_001);
    version.fieldUint(4, 4242);
    writer.fieldMessage(7, version.finish());
  }
  return writer.finish();
}

it("checks E4b parts and digests: length, version, write verdict on part 0, hash", () => {
  const mib = 1024 * 1024;
  const part0 = readWorkspaceFile(
    fullReadReply({ data: new Uint8Array(mib), sizeBytes: mib + 2, truncated: true, access: true }),
  );
  expect(part0.version).toEqual({
    sizeBytes: mib + 2,
    modifiedUnixSeconds: 1_764_288_000,
    changedUnixSeconds: 1_764_288_001,
    inode: 4242,
  });
  verifyWorkspaceFile({ kind: "chunk", offset: 0 }, part0);
  // Part 0 must carry the verdict; a later part must not, and its length must be exact.
  expect(() => verifyWorkspaceFile({ kind: "chunk", offset: mib }, part0)).toThrow();
  const part1 = readWorkspaceFile(fullReadReply({ data: data.subarray(0, 2), sizeBytes: mib + 2 }));
  verifyWorkspaceFile({ kind: "chunk", offset: mib }, part1);
  // Shorter than reported: the file changed under the read; accepted (the full-read loop
  // restarts) only when it says it is short. Never longer than reported.
  const short = readWorkspaceFile(fullReadReply({ data: data.subarray(0, 1), sizeBytes: mib + 2 }));
  expect(() => verifyWorkspaceFile({ kind: "chunk", offset: mib }, short)).toThrow();
  const shortFlagged = readWorkspaceFile(
    fullReadReply({ data: data.subarray(0, 1), sizeBytes: mib + 2, truncated: true }),
  );
  verifyWorkspaceFile({ kind: "chunk", offset: mib }, shortFlagged);
  const long = readWorkspaceFile(fullReadReply({ data: data.subarray(0, 3), sizeBytes: mib + 3 }));
  expect(() => verifyWorkspaceFile({ kind: "chunk", offset: mib + 1 }, long)).toThrow();
  const unversioned = readWorkspaceFile(
    fullReadReply({ data: data.subarray(0, 2), sizeBytes: mib + 2, version: false }),
  );
  expect(() => verifyWorkspaceFile({ kind: "chunk", offset: mib }, unversioned)).toThrow();

  const hashed = readWorkspaceFile(fullReadReply({ sizeBytes: mib + 2, sha256: digest }));
  verifyWorkspaceFile({ kind: "digest", offset: 0, length: mib }, hashed);
  expect(hashed.sha256).toBe(digest.toString("hex"));
  expect(() => verifyWorkspaceFile({ kind: "digest", offset: 0, length: mib }, part1)).toThrow();
  expect(() =>
    verifyWorkspaceFile(
      { kind: "digest", offset: 0, length: mib },
      readWorkspaceFile(fullReadReply({ sizeBytes: 2 })),
    ),
  ).toThrow();
  // A range never carries a version.
  expect(() =>
    verifyWorkspaceFile(
      { kind: "range", offset: 0, maxBytes: 2 },
      readWorkspaceFile(fullReadReply({ data: data.subarray(0, 2), sizeBytes: 2 })),
    ),
  ).toThrow();
});
