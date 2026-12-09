import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { FinderDropReceipt } from "@bigbud/contracts/transfer/finderDrop.schema.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferExecutionRow } from "./transferJournal.ts";
import { resolvedSpecToJob } from "./transferResolvedSpec.job.ts";
import { makeResolvedTransferSpec } from "./transferResolvedSpec.ts";
import { verifyFinderDropReceipt } from "./finderDropReceipt.verify.ts";

const KEY = "ab".repeat(32);
const DOMAIN = "bigbud-finder-drop-delivery-v1";
let root: string;
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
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
  roots.push(root);
  const stage = join(root, "Desktop", ".bigbud-finder-stage");
  const destination = join(root, "Desktop", "actual.txt");
  await mkdir(stage, { recursive: true });
  await writeFile(destination, "published");
  const publishedPath = join(stage, "actual.txt");
  const transferId = "12".repeat(16);
  const job = resolvedSpecToJob(
    makeResolvedTransferSpec({
      transferId,
      direction: "download",
      kind,
      sources: [
        {
          kind: "workspace",
          executionTargetId: "ssh:fixture",
          workspaceRoot: "/workspace",
          relativePaths: ["actual.txt"],
        },
      ],
      destination: { kind: "local", paths: [stage] },
      placement: "tree",
    }),
    new Date().toISOString(),
  );
  const execution: TransferExecutionRow = { ...job, state: "done" };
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
  await rm(stage, { recursive: true });
  return { signed, snapshot, execution, destination };
}
it("accepts native-signed delivery proof for production journal roots", async () => {
  for (const kind of ["agent", "directSsh"] as const) {
    const fixtureData = await fixture(kind);
    expect(fixtureData.execution.destinationRelative).toBe(".bigbud-finder-stage");
    expect(fixtureData.execution.destinationRoot).toBe(join(root, "Desktop"));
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
  const linkedDestination = join(root, "Desktop", "linked.txt");
  await symlink(data.destination, linkedDestination);
  expect(
    await verifyFinderDropReceipt({
      receipt: receipt({ ...data.signed, destinationPath: linkedDestination }),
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
  for (const execution of [
    { ...data.execution, destinationRelative: "../outside" },
    { ...data.execution, destinationTargetId: "ssh:other" },
    { ...data.execution, placement: "terminalStaging" as const },
    { ...data.execution, transferId: "34".repeat(16) },
  ]) {
    expect(
      await verifyFinderDropReceipt({
        receipt: data.signed,
        keyHex: KEY,
        snapshot: data.snapshot,
        execution,
      }),
    ).toBe(false);
  }
});
