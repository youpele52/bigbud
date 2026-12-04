import { createHmac } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  canonicalizeTransferDirectory,
  canonicalizeTransferSource,
  mintTransferGrant,
} from "./transferGrants";

describe("desktop transfer grants", () => {
  it("canonicalizes ordinary dropped files and rejects symlinks", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bigbud-transfer-grant-"));
    try {
      const file = path.join(root, "source.txt");
      const link = path.join(root, "link.txt");
      await fs.writeFile(file, "data");
      await fs.symlink(file, link);
      expect(await canonicalizeTransferSource(file)).toBe(await fs.realpath(file));
      expect(await canonicalizeTransferSource(link)).toBeNull();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  it("accepts canonical directories but rejects symlink and file destinations", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "bigbud-transfer-destination-"));
    try {
      const dir = path.join(root, "folder");
      const file = path.join(root, "file");
      const link = path.join(root, "folder-link");
      await fs.mkdir(dir);
      await fs.writeFile(file, "data");
      await fs.symlink(dir, link);
      expect(await canonicalizeTransferDirectory(dir)).toBe(await fs.realpath(dir));
      expect(await canonicalizeTransferDirectory(file)).toBeNull();
      expect(await canonicalizeTransferDirectory(link)).toBeNull();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("uses the server's length-prefixed canonical HMAC representation", () => {
    const key = "ab".repeat(32);
    const grant = mintTransferGrant(
      key,
      {
        operation: "upload",
        direction: "upload",
        canonicalLocalPath: "/tmp/a file",
        targetId: "host-1",
      },
      1_000,
    )!;
    expect(grant.expiryUnixMs).toBe(601_000);
    const values = [
      "bigbud-transfer-grant-v1",
      grant.operation,
      grant.direction,
      grant.canonicalLocalPath,
      grant.targetId,
      String(grant.expiryUnixMs),
      grant.nonce128,
    ];
    const bytes = Buffer.concat(
      values.map((value) => {
        const content = Buffer.from(value, "utf8");
        const length = Buffer.alloc(4);
        length.writeUInt32BE(content.length);
        return Buffer.concat([length, content]);
      }),
    );
    expect(grant.mac).toBe(
      createHmac("sha256", Buffer.from(key, "hex")).update(bytes).digest("hex"),
    );
    expect(grant.nonce128).toMatch(/^[0-9a-f]{32}$/);
    expect(
      mintTransferGrant("not-a-key", {
        operation: "upload",
        direction: "upload",
        canonicalLocalPath: "/tmp/a",
        targetId: "host-1",
      }),
    ).toBeNull();
  });
});
