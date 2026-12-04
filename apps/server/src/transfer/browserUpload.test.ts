import { createHash, randomBytes } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TRANSFER_UPLOAD_PART_BYTES } from "@bigbud/contracts/transfer/transfer.limits.ts";
import {
  appendBrowserUpload,
  beginBrowserUpload,
  cancelBrowserUpload,
  resumeBrowserUpload,
  sweepBrowserUploads,
  takeFinalizedBrowserUpload,
} from "./browserUpload";

const roots: string[] = [];
async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "browser-upload-"));
  roots.push(root);
  return root;
}
function begin(transferId: string, bytes: Buffer, owner = "owner") {
  return {
    transferId,
    owner,
    filename: "payload.bin",
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("browser upload staging", () => {
  it("accepts sequential chunks and exact duplicates; exposes once", async () => {
    const root = await setup();
    const bytes = Buffer.from("hello world");
    const session = await beginBrowserUpload(root, begin(randomBytes(16).toString("hex"), bytes));
    expect(
      await appendBrowserUpload(session, {
        entryIndex: 0,
        offset: 0,
        data: Buffer.from("hello ").toString("base64"),
      }),
    ).toEqual({ nextOffset: 6, complete: false });
    expect(
      await appendBrowserUpload(session, {
        entryIndex: 0,
        offset: 0,
        data: Buffer.from("hello ").toString("base64"),
      }),
    ).toEqual({ nextOffset: 6, complete: false });
    expect(
      await appendBrowserUpload(session, {
        entryIndex: 0,
        offset: 6,
        data: Buffer.from("world").toString("base64"),
      }),
    ).toEqual({ nextOffset: 11, complete: true });
    expect(await readFile(await takeFinalizedBrowserUpload(session), "utf8")).toBe("hello world");
    await expect(takeFinalizedBrowserUpload(session)).rejects.toMatchObject({
      code: "AlreadyConsumed",
    });
  });
  it("resumes only a retained prefix that matches its key-bound chunk manifest", async () => {
    const root = await setup();
    const key = randomBytes(32).toString("hex");
    const firstChunk = Buffer.alloc(TRANSFER_UPLOAD_PART_BYTES, 0x61);
    const finalChunk = Buffer.from("z");
    const binding = {
      keyHash: createHash("sha256").update(key).digest("hex"),
      chunks: [firstChunk, finalChunk].map((chunk) =>
        createHash("sha256").update(chunk).digest("hex"),
      ),
    };
    const session = await beginBrowserUpload(root, {
      ...begin(randomBytes(16).toString("hex"), Buffer.concat([firstChunk, finalChunk])),
      binding,
    });
    await appendBrowserUpload(session, {
      entryIndex: 0,
      offset: 0,
      data: firstChunk.toString("base64"),
    });
    expect(
      await resumeBrowserUpload(
        session,
        binding,
        "payload.bin",
        firstChunk.length + finalChunk.length,
      ),
    ).toBe(firstChunk.length);
    await expect(
      resumeBrowserUpload(
        session,
        { ...binding, keyHash: "0".repeat(64) },
        "payload.bin",
        firstChunk.length + finalChunk.length,
      ),
    ).rejects.toMatchObject({ code: "InvalidMetadata" });
    await writeFile(path.join(session.sessionDir, "source"), Buffer.from("b"), { flag: "r+" });
    await expect(
      resumeBrowserUpload(session, binding, "payload.bin", firstChunk.length + finalChunk.length),
    ).rejects.toMatchObject({ code: "HashMismatch" });
  });
  it("computes and persists SHA-256 when begin omits the expected digest", async () => {
    const root = await setup();
    const transferId = randomBytes(16).toString("hex");
    const bytes = Buffer.from("hash during transfer");
    const session = await beginBrowserUpload(root, {
      transferId,
      owner: "owner",
      filename: "payload.bin",
      size: bytes.length,
    });
    await appendBrowserUpload(session, {
      entryIndex: 0,
      offset: 0,
      data: bytes.toString("base64"),
    });
    const metadata = JSON.parse(
      await readFile(path.join(session.sessionDir, ".bigbud-browser-upload-session"), "utf8"),
    ) as { sha256?: string; sha256Computed: boolean };
    expect(metadata.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(metadata.sha256Computed).toBe(true);
  });
  it("finalizes the empty-file hash immediately", async () => {
    const root = await setup();
    const session = await beginBrowserUpload(
      root,
      begin(randomBytes(16).toString("hex"), Buffer.alloc(0)),
    );
    expect(await readFile(await takeFinalizedBrowserUpload(session))).toHaveLength(0);
    const metadata = JSON.parse(
      await readFile(path.join(session.sessionDir, ".bigbud-browser-upload-session"), "utf8"),
    ) as { sha256: string; sha256Computed: boolean };
    expect(metadata.sha256).toBe(createHash("sha256").update(Buffer.alloc(0)).digest("hex"));
    expect(metadata.sha256Computed).toBe(true);
  });
  it("retries a completed-session chunk in a 1 TiB sparse source", async () => {
    const root = await setup();
    const session = await beginBrowserUpload(
      root,
      begin(randomBytes(16).toString("hex"), Buffer.alloc(0)),
    );
    const sourcePath = path.join(session.sessionDir, "source");
    const metadataPath = path.join(session.sessionDir, ".bigbud-browser-upload-session");
    const sparseSize = 1_099_511_627_776;
    await truncate(sourcePath, sparseSize);
    const metadata = JSON.parse(await readFile(metadataPath, "utf8")) as {
      size: number;
      sha256: string;
      completedAt: number;
    };
    metadata.size = sparseSize;
    metadata.sha256 = "0".repeat(64);
    metadata.completedAt = Date.now();
    await writeFile(metadataPath, JSON.stringify(metadata));
    const chunk = Buffer.alloc(64 * 1024);
    expect(
      await appendBrowserUpload(session, {
        entryIndex: 0,
        offset: sparseSize - chunk.length,
        data: chunk.toString("base64"),
      }),
    ).toEqual({ nextOffset: sparseSize, complete: true });
  });
  it("rejects offset, entry and hash violations", async () => {
    const root = await setup();
    const bytes = Buffer.from("abc");
    const session = await beginBrowserUpload(root, {
      ...begin(randomBytes(16).toString("hex"), bytes),
      sha256: "f".repeat(64),
    });
    await expect(
      appendBrowserUpload(session, { entryIndex: 1, offset: 0, data: bytes.toString("base64") }),
    ).rejects.toMatchObject({ code: "InvalidEntry" });
    await expect(
      appendBrowserUpload(session, { entryIndex: 0, offset: 1, data: bytes.toString("base64") }),
    ).rejects.toMatchObject({ code: "InvalidOffset" });
    await expect(
      appendBrowserUpload(session, { entryIndex: 0, offset: 0, data: bytes.toString("base64") }),
    ).rejects.toMatchObject({ code: "HashMismatch" });
  });
  it("rejects symlinked staging and forged owner marker", async () => {
    const root = await setup();
    const stateTarget = path.join(root, "state-target");
    await mkdir(stateTarget);
    const stateLink = path.join(root, "state-link");
    await symlink(stateTarget, stateLink);
    await expect(
      beginBrowserUpload(stateLink, begin(randomBytes(16).toString("hex"), Buffer.from("x"))),
    ).rejects.toMatchObject({ code: "UnsafePath" });
    const real = path.join(root, "real");
    await mkdir(real);
    await symlink(real, path.join(root, "browser-upload-staging"));
    await expect(
      beginBrowserUpload(root, begin(randomBytes(16).toString("hex"), Buffer.from("x"))),
    ).rejects.toMatchObject({ code: "UnsafePath" });
    const clean = await setup();
    const session = await beginBrowserUpload(
      clean,
      begin(randomBytes(16).toString("hex"), Buffer.from("x")),
    );
    await writeFile(path.join(session.sessionDir, ".bigbud-browser-upload-owner"), "intruder");
    await expect(
      appendBrowserUpload(session, {
        entryIndex: 0,
        offset: 0,
        data: Buffer.from("x").toString("base64"),
      }),
    ).rejects.toMatchObject({ code: "InvalidOwnerMarker" });
    const sourceSession = await beginBrowserUpload(
      clean,
      begin(randomBytes(16).toString("hex"), Buffer.from("y")),
    );
    const external = path.join(clean, "external");
    await writeFile(external, "y");
    await rm(path.join(sourceSession.sessionDir, "source"));
    await symlink(external, path.join(sourceSession.sessionDir, "source"));
    await expect(
      appendBrowserUpload(sourceSession, {
        entryIndex: 0,
        offset: 0,
        data: Buffer.from("y").toString("base64"),
      }),
    ).rejects.toMatchObject({ code: "UnsafePath" });
    const metadataSession = await beginBrowserUpload(
      clean,
      begin(randomBytes(16).toString("hex"), Buffer.from("z")),
    );
    await rm(path.join(metadataSession.sessionDir, ".bigbud-browser-upload-session"));
    await symlink(
      external,
      path.join(metadataSession.sessionDir, ".bigbud-browser-upload-session"),
    );
    await expect(
      appendBrowserUpload(metadataSession, {
        entryIndex: 0,
        offset: 0,
        data: Buffer.from("z").toString("base64"),
      }),
    ).rejects.toMatchObject({ code: "UnsafePath" });
  });
  it("cancels and sweeps incomplete sessions while preserving recent completion", async () => {
    const root = await setup();
    const first = await beginBrowserUpload(
      root,
      begin(randomBytes(16).toString("hex"), Buffer.from("a")),
    );
    await cancelBrowserUpload(first);
    const recent = await beginBrowserUpload(
      root,
      begin(randomBytes(16).toString("hex"), Buffer.alloc(0)),
    );
    const orphanId = randomBytes(16).toString("hex");
    const orphan = await beginBrowserUpload(root, begin(orphanId, Buffer.from("b")));
    const malformedId = randomBytes(16).toString("hex");
    const malformed = await beginBrowserUpload(root, begin(malformedId, Buffer.from("c")));
    await writeFile(path.join(malformed.sessionDir, ".bigbud-browser-upload-session"), "{");
    const unknown = path.join(path.dirname(recent.sessionDir), "unknown");
    await mkdir(unknown);
    await sweepBrowserUploads(root);
    expect(await readdir(path.dirname(recent.sessionDir))).toContain(
      path.basename(recent.sessionDir),
    );
    expect(await readdir(path.dirname(orphan.sessionDir))).not.toContain(orphanId);
    expect(await readdir(path.dirname(malformed.sessionDir))).not.toContain(malformedId);
    expect(await readdir(path.dirname(recent.sessionDir))).toContain("unknown");
  });
  it("rejects dot names and control characters", async () => {
    const root = await setup();
    for (const filename of [
      ".",
      "..",
      `bad${String.fromCharCode(10)}name`,
      `bad${String.fromCharCode(0)}name`,
    ]) {
      await expect(
        beginBrowserUpload(root, {
          ...begin(randomBytes(16).toString("hex"), Buffer.alloc(0)),
          filename,
        }),
      ).rejects.toMatchObject({ code: "InvalidMetadata" });
    }
  });
  it("serializes duplicate chunks and concurrent finalization consumption", async () => {
    const root = await setup();
    const bytes = Buffer.from("abcdef");
    const session = await beginBrowserUpload(root, begin(randomBytes(16).toString("hex"), bytes));
    const first = { entryIndex: 0, offset: 0, data: Buffer.from("abc").toString("base64") };
    const duplicates = await Promise.all([
      appendBrowserUpload(session, first),
      appendBrowserUpload(session, first),
    ]);
    expect(duplicates).toEqual([
      { nextOffset: 3, complete: false },
      { nextOffset: 3, complete: false },
    ]);
    await appendBrowserUpload(session, {
      entryIndex: 0,
      offset: 3,
      data: Buffer.from("def").toString("base64"),
    });
    const takes = await Promise.allSettled([
      takeFinalizedBrowserUpload(session),
      takeFinalizedBrowserUpload(session),
    ]);
    expect(takes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(takes.filter((result) => result.status === "rejected")).toHaveLength(1);
  });
  it("removes expired completed sessions but preserves recent completed sessions", async () => {
    const root = await setup();
    const expired = await beginBrowserUpload(
      root,
      begin(randomBytes(16).toString("hex"), Buffer.alloc(0)),
    );
    const recent = await beginBrowserUpload(
      root,
      begin(randomBytes(16).toString("hex"), Buffer.alloc(0)),
    );
    const invalidDigest = await beginBrowserUpload(
      root,
      begin(randomBytes(16).toString("hex"), Buffer.alloc(0)),
    );
    const invalidPath = path.join(invalidDigest.sessionDir, ".bigbud-browser-upload-session");
    const invalidMetadata = JSON.parse(await readFile(invalidPath, "utf8")) as {
      sha256Computed: boolean;
    };
    invalidMetadata.sha256Computed = false;
    await writeFile(invalidPath, JSON.stringify(invalidMetadata));
    for (const session of [expired, recent]) {
      const metadataPath = path.join(session.sessionDir, ".bigbud-browser-upload-session");
      const metadata = JSON.parse(await readFile(metadataPath, "utf8")) as { completedAt: number };
      metadata.completedAt = session === expired ? 1 : Date.now();
      await writeFile(metadataPath, JSON.stringify(metadata));
    }
    await sweepBrowserUploads(root);
    const remaining = await readdir(path.dirname(recent.sessionDir));
    expect(remaining).toContain(path.basename(recent.sessionDir));
    expect(remaining).not.toContain(path.basename(expired.sessionDir));
    expect(remaining).not.toContain(path.basename(invalidDigest.sessionDir));
  });
  it("enforces the maximum accepted file size", async () => {
    const root = await setup();
    await expect(
      beginBrowserUpload(root, {
        transferId: randomBytes(16).toString("hex"),
        owner: "owner",
        filename: "large",
        size: 1_099_511_627_777,
        sha256: "0".repeat(64),
      }),
    ).rejects.toMatchObject({ code: "SizeLimit" });
  });
});
