import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  confirmAndMintRemoveHostFilesGrant,
  REMOVE_HOST_FILES_CONFIRMATION,
} from "./transferRemoveHostFiles";

const key = "cd".repeat(32);

describe("remove host transfer files grant", () => {
  it("does not mint a grant when the user cancels or the key is unavailable", async () => {
    const confirm = vi.fn(async () => false);
    expect(await confirmAndMintRemoveHostFilesGrant("host-1", key, confirm)).toBeNull();
    expect(confirm).toHaveBeenCalledWith(REMOVE_HOST_FILES_CONFIRMATION);
    expect(await confirmAndMintRemoveHostFilesGrant("host-1", null, confirm)).toBeNull();
  });

  it("mints a signed, host-scoped removal grant only after confirmation", async () => {
    const confirm = vi.fn(async () => true);
    expect(REMOVE_HOST_FILES_CONFIRMATION).toContain(
      "all stages belonging to live transfers will be kept",
    );
    const grant = await confirmAndMintRemoveHostFilesGrant("host-1", key, confirm);
    expect(grant).toMatchObject({
      operation: "removeHostFiles",
      direction: "none",
      canonicalLocalPath: "",
      targetId: "host-1",
    });
    expect(grant?.expiryUnixMs).toBeGreaterThan(Date.now());
    expect(grant?.nonce128).toMatch(/^[0-9a-f]{32}$/);
    const fields = [
      "bigbud-transfer-grant-v1",
      "removeHostFiles",
      "none",
      "",
      "host-1",
      String(grant?.expiryUnixMs),
      grant?.nonce128 ?? "",
    ];
    const payload = Buffer.concat(
      fields.map((field) => {
        const bytes = Buffer.from(field, "utf8");
        const length = Buffer.alloc(4);
        length.writeUInt32BE(bytes.length);
        return Buffer.concat([length, bytes]);
      }),
    );
    expect(grant?.mac).toBe(
      createHmac("sha256", Buffer.from(key, "hex")).update(payload).digest("hex"),
    );
    expect(confirm).toHaveBeenCalledOnce();
  });
});
