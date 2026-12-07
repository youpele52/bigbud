import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { FinderDropReceipt } from "@bigbud/contracts/transfer/finderDrop.schema.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { verifyFinderDropReceipt } from "./finderDropReceipt.verify.ts";

const KEY = "ab".repeat(32);
const DOMAIN = "bigbud-finder-drop-delivery-v1";
let root: string;
afterEach(async () => rm(root, { recursive: true, force: true }));
function prefix(value: string) {
  const bytes = Buffer.from(value);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([size, bytes]);
}
function receipt(fields: Omit<FinderDropReceipt, "mac">): FinderDropReceipt {
  const values = [
    DOMAIN,
    fields.transferId,
    fields.publishedPath,
    fields.stageRoot,
    fields.destinationPath,
    fields.grantNonce128,
    String(fields.issuedAtUnixMs),
    fields.nonce128,
  ];
  return {
    ...fields,
    mac: createHmac("sha256", Buffer.from(KEY, "hex"))
      .update(Buffer.concat(values.map(prefix)))
      .digest("hex"),
  };
}
async function fixture(kind: "agent" | "directSsh" = "agent") {
  root = await realpath(await mkdtemp(join(tmpdir(), "bigbud-finder-receipt-")));
  const stage = join(root, "stage");
  const destination = join(root, "native", "actual.txt");
  await mkdir(stage);
  await mkdir(join(root, "native"));
  await writeFile(destination, "published");
  const publishedPath = join(stage, "actual.txt");
  const transferId = "12".repeat(16);
  const snapshot: TransferSnapshot = {
    transferId,
    state: "done",
    bytesDone: 9,
    bytesTotal: 9,
    filesDone: 1,
    filesTotal: 1,
    savedByDelta: 0,
    warnings: [],
    published: [
      {
        sourcePath: "actual.txt",
        destinationPath: publishedPath,
        renamed: false,
        kind: "file",
        sizeBytes: 9,
      },
    ],
  };
  const signed = receipt({
    transferId,
    publishedPath,
    stageRoot: stage,
    destinationPath: destination,
    grantNonce128: randomBytes(16).toString("hex"),
    issuedAtUnixMs: Date.now(),
    nonce128: randomBytes(16).toString("hex"),
  });
  const execution = {
    direction: "download" as const,
    kind,
    sourceTargetId: "ssh:fixture",
    destinationRoot: stage,
    destinationRelative: ".",
  };
  return { signed, snapshot, execution, destination };
}
it("accepts native-signed delivery proof for agent and direct SSH publications", async () => {
  for (const kind of ["agent", "directSsh"] as const) {
    const fixtureData = await fixture(kind);
    expect(
      await verifyFinderDropReceipt({
        receipt: fixtureData.signed,
        keyHex: KEY,
        snapshot: fixtureData.snapshot,
        execution: fixtureData.execution,
      }),
    ).toBe(true);
    const finalizedSnapshot = {
      ...fixtureData.snapshot,
      published: fixtureData.snapshot.published.map((entry) => ({
        ...entry,
        destinationPath: fixtureData.destination,
      })),
    };
    expect(
      await verifyFinderDropReceipt({
        receipt: fixtureData.signed,
        keyHex: KEY,
        snapshot: finalizedSnapshot,
        execution: {
          ...fixtureData.execution,
          destinationRoot: dirname(fixtureData.destination),
          destinationRelative: ".",
        },
      }),
    ).toBe(true);
    await rm(root, { recursive: true, force: true });
  }
});
it("rejects renderer path tampering, bad signatures, and unsuccessful publications", async () => {
  const data = await fixture();
  expect(
    await verifyFinderDropReceipt({
      receipt: { ...data.signed, destinationPath: join(root, "forged.txt") },
      keyHex: KEY,
      snapshot: data.snapshot,
      execution: data.execution,
    }),
  ).toBe(false);
  expect(
    await verifyFinderDropReceipt({
      receipt: { ...data.signed, mac: "00".repeat(32) },
      keyHex: KEY,
      snapshot: data.snapshot,
      execution: data.execution,
    }),
  ).toBe(false);
  expect(
    await verifyFinderDropReceipt({
      receipt: data.signed,
      keyHex: KEY,
      snapshot: { ...data.snapshot, state: "failed" },
      execution: data.execution,
    }),
  ).toBe(false);
  expect(
    await verifyFinderDropReceipt({
      receipt: data.signed,
      keyHex: KEY,
      snapshot: data.snapshot,
      execution: { ...data.execution, kind: "browserUpload" },
    }),
  ).toBe(false);
});
