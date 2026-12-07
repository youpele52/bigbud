import { expect, it } from "vitest";
import { signFinderDropReceipt } from "./finderDropReceipt";

it("signs a bounded receipt only when main has all required native publication facts", () => {
  const input = {
    keyHex: "ab".repeat(32),
    transferId: "12".repeat(16),
    publishedPath: "/tmp/.bigbud-finder-stage/item.txt",
    stageRoot: "/tmp/.bigbud-finder-stage",
    destinationPath: "/Users/example/item.txt",
    grantNonce128: "34".repeat(16),
    now: () => 1_800_000_000_000,
  };
  expect(signFinderDropReceipt(input)).toMatchObject({
    transferId: input.transferId,
    publishedPath: input.publishedPath,
    destinationPath: input.destinationPath,
    grantNonce128: input.grantNonce128,
    issuedAtUnixMs: 1_800_000_000_000,
  });
  expect(signFinderDropReceipt({ ...input, destinationPath: "x".repeat(4097) })).toBeNull();
  expect(signFinderDropReceipt({ ...input, keyHex: "bad" })).toBeNull();
});
