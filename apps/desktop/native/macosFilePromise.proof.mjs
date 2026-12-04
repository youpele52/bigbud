import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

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
  process.stdout.write("AppKit promise write and atomic no-replace publish passed.\n");
} finally {
  await rm(root, { recursive: true, force: true });
}
