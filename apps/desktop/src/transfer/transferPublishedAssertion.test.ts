import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearPublishedGrantNonces,
  isPublishedPathWithinRoot,
  verifyAndConsumePublishedGrant,
} from "./transferPublishedAssertion";

const key = "ab".repeat(32);
function makeGrant(overrides: Record<string, unknown> = {}) {
  const fields = {
    transferId: "a1".repeat(16),
    canonicalLocalPath: "/downloads/job/output.txt",
    destinationRoot: "/downloads/job",
    expiryUnixMs: 25_000,
    nonce128: "b2".repeat(16),
    ...overrides,
  } as {
    transferId: string;
    canonicalLocalPath: string;
    destinationRoot: string;
    expiryUnixMs: number;
    nonce128: string;
  };
  const values = [
    "bigbud-transfer-published-v1",
    fields.transferId,
    fields.canonicalLocalPath,
    fields.destinationRoot,
    String(fields.expiryUnixMs),
    fields.nonce128,
  ];
  const input = Buffer.concat(
    values.map((value) => {
      const bytes = Buffer.from(value, "utf8");
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      return Buffer.concat([length, bytes]);
    }),
  );
  return {
    ...fields,
    mac: createHmac("sha256", Buffer.from(key, "hex")).update(input).digest("hex"),
  };
}

afterEach(clearPublishedGrantNonces);

describe("server-issued published transfer assertions", () => {
  it("accepts a valid assertion once and rejects replay", () => {
    const grant = makeGrant();
    expect(verifyAndConsumePublishedGrant(grant, key, "/downloads/job", 10_000)).toEqual(grant);
    expect(verifyAndConsumePublishedGrant(grant, key, "/downloads/job", 10_000)).toBeNull();
  });

  it("rejects forged MACs and tampered path or transfer ID", () => {
    const grant = makeGrant();
    expect(
      verifyAndConsumePublishedGrant(
        { ...grant, mac: "00".repeat(32) },
        key,
        "/downloads/job",
        10_000,
      ),
    ).toBeNull();
    expect(
      verifyAndConsumePublishedGrant(
        { ...grant, canonicalLocalPath: "/elsewhere/file" },
        key,
        "/downloads/job",
        10_000,
      ),
    ).toBeNull();
    expect(
      verifyAndConsumePublishedGrant(
        { ...grant, transferId: "c3".repeat(16) },
        key,
        "/downloads/job",
        10_000,
      ),
    ).toBeNull();
  });

  it("rejects wrong destination root and expired or overlong assertions", () => {
    const grant = makeGrant();
    expect(verifyAndConsumePublishedGrant(grant, key, "/downloads/other", 10_000)).toBeNull();
    expect(
      verifyAndConsumePublishedGrant(
        makeGrant({ expiryUnixMs: 9_999 }),
        key,
        "/downloads/job",
        10_000,
      ),
    ).toBeNull();
    expect(
      verifyAndConsumePublishedGrant(
        makeGrant({ expiryUnixMs: 40_001 }),
        key,
        "/downloads/job",
        10_000,
      ),
    ).toBeNull();
  });

  it("requires the assertion path to be beneath, not equal to, its root", () => {
    expect(isPublishedPathWithinRoot("/downloads/job/out.txt", "/downloads/job")).toBe(true);
    expect(isPublishedPathWithinRoot("/downloads/job-escape/out.txt", "/downloads/job")).toBe(
      false,
    );
    expect(isPublishedPathWithinRoot("/downloads/job", "/downloads/job")).toBe(false);
  });
});
