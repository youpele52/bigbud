import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { crc32, deflateSync } from "node:zlib";

/** base::Pickle::WriteString16: the UTF-16 unit count, the units, then padding to 4 bytes. */
function string16(text) {
  const units = Buffer.from(text, "utf16le");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(text.length);
  return Buffer.concat([length, units, Buffer.alloc((4 - (units.length % 4)) % 4)]);
}

/** An opaque grey PNG of the given pixel size, standing in for a captured Files panel row. */
function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + width * 3), 0x80);
  for (let row = 0; row < height; row++) rows[row * (1 + width * 3)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const require = createRequire(import.meta.url);
const rawAddonPath = process.argv[2];
if (!rawAddonPath) throw new Error("Pass the compiled macosFilePromise.node path.");
const addonPath = resolve(rawAddonPath);
const addon = require(addonPath);
const root = await mkdtemp(join(tmpdir(), "bigbud-file-promise-proof-"));
try {
  const destination = join(root, "finder-promise.txt");
  await addon.writePromiseProof(destination);
  assert.equal(await readFile(destination, "utf8"), "bigbud AppKit file promise proof\n");

  const stage = join(root, "stage");
  const pickedParent = join(root, "picked");
  await mkdir(stage);
  await mkdir(pickedParent);
  await writeFile(join(stage, "safe-staged-name"), "published once");
  const promisedPath = join(pickedParent, "finder-renamed-name.txt");
  assert.equal(addon.publishMacPromisedItem(stage, "safe-staged-name", promisedPath), true);
  assert.equal(await readFile(promisedPath, "utf8"), "published once");

  await mkdir(join(stage, "folder-source"));
  await writeFile(join(stage, "folder-source", "inside.txt"), "folder published");
  const promisedFolder = join(pickedParent, "finder-folder");
  assert.equal(addon.publishMacPromisedItem(stage, "folder-source", promisedFolder), true);
  assert.equal(await readFile(join(promisedFolder, "inside.txt"), "utf8"), "folder published");

  await writeFile(join(stage, "no-overwrite"), "must remain staged");
  await writeFile(join(pickedParent, "existing.txt"), "existing destination");
  assert.throws(() =>
    addon.publishMacPromisedItem(stage, "no-overwrite", join(pickedParent, "existing.txt")),
  );
  assert.equal(await readFile(join(stage, "no-overwrite"), "utf8"), "must remain staged");
  // The in-app half of the drag: Chromium reads `DataTransfer` custom data from this pickle
  // (base::Pickle of a uint32 count, then UTF-16 type and value), beside the Finder promise.
  const mimeType = "application/x-bigbud-files-panel-entry";
  const value = JSON.stringify({ name: "né.txt", path: "/root/né.txt", entryKind: "file" });
  const count = Buffer.alloc(4);
  count.writeUInt32LE(1);
  const payload = Buffer.concat([count, string16(mimeType), string16(value)]);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  const drag = addon.webDragDataProof(mimeType, value);
  assert.equal(drag.written, true);
  assert.deepEqual(Buffer.from(drag.webCustomData), Buffer.concat([header, payload]));
  assert.ok(drag.types.includes("org.chromium.web-custom-data"));
  assert.ok(
    drag.types.some((type) => type.includes("promise")),
    drag.types.join(", "),
  );
  assert.equal(addon.setPendingWebDragData(Buffer.alloc(8, 1), mimeType, value), true);
  assert.equal(
    addon.setPendingWebDragData(Buffer.alloc(8, 1), mimeType, "x".repeat(20_000)),
    false,
  );
  assert.equal(addon.setPendingWebDragData(Buffer.alloc(8, 1)), false);
  // The row image: a 2x snapshot of a 300 x 24 point row, 48 points below the top of a
  // 420 x 288 point view, becomes the dragging item's image exactly over that row.
  const row = png(600, 48);
  const pressed = addon.dragImageProof(row, [0, 48, 300, 24], [420, 288], [40, 230]);
  assert.deepEqual(pressed, {
    frameX: 0,
    frameY: 216,
    frameWidth: 300,
    frameHeight: 24,
    imageWidth: 300,
    imageHeight: 24,
    pixelsWide: 600,
    pixelsHigh: 48,
    decoded: true,
  });
  // A mouse-down that was not on the row, a row outside the view, and bytes that are not a PNG
  // all keep the generic 64-point icon centred on the pointer.
  const icon = { frameX: 8, frameY: 68, frameWidth: 64, frameHeight: 64 };
  assert.deepEqual(addon.dragImageProof(row, [0, 48, 300, 24], [420, 288], [40, 100]), {
    ...pressed,
    ...icon,
    imageWidth: 32,
    imageHeight: 32,
  });
  assert.partialDeepStrictEqual(
    addon.dragImageProof(row, [200, 48, 300, 24], [420, 288], [240, 230]),
    { frameWidth: 64, frameHeight: 64, decoded: true },
  );
  assert.partialDeepStrictEqual(
    addon.dragImageProof(Buffer.from("not a png"), [0, 48, 300, 24], [420, 288], [40, 230]),
    { frameWidth: 64, frameHeight: 64, decoded: false },
  );
  const window = Buffer.alloc(8, 1);
  assert.equal(addon.setPendingDragImage(window, row, 0, 48, 300, 24), true);
  assert.equal(addon.setPendingDragImage(window, row, 0, 48, 300, 2400), false);
  assert.equal(addon.setPendingDragImage(window, row, -1, 48, 300, 24), false);
  assert.equal(addon.setPendingDragImage(window, row, 0, 48, Number.NaN, 24), false);
  assert.equal(addon.setPendingDragImage(window, row.subarray(0, 40), 0, 48, 300, 24), false);
  assert.equal(addon.setPendingDragImage(window, row, 0, 48, 300, 24), true);
  assert.equal(addon.setPendingDragImage(window), false);
  // A mouse button released before the drag starts cancels it without a reason, so nothing is
  // shown to the user; with the button held but no mouse-down in the window, the start fails.
  const view = addon.windowHandleProof();
  const cancelled = [];
  const start = () =>
    addon.startFilePromise(
      view,
      "note.txt",
      "file",
      () => assert.fail("no destination is ever requested"),
      (reason) => cancelled.push(reason),
    );
  addon.setLeftMouseButtonProof(false);
  assert.equal(start(), true);
  assert.deepEqual(cancelled, [null]);
  addon.setLeftMouseButtonProof(true);
  assert.equal(start(), false);
  assert.deepEqual(cancelled, [null]);
  process.stdout.write(
    "AppKit promise write, in-app drag data, row drag image, released-button cancel and atomic no-replace publish passed.\n",
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
