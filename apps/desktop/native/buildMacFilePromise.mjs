import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { MAC_FILE_PROMISE_SOURCES } from "./macFilePromiseSources.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../..");
const sources = MAC_FILE_PROMISE_SOURCES.map((filename) => resolve(scriptDir, filename));
const output = resolve(process.argv[2] ?? "");
const arch = process.argv[3];
const proofMode = process.argv[4] === "--proof";
if (!process.argv[2] || !["arm64", "x64"].includes(arch)) {
  process.stderr.write("Usage: node buildMacFilePromise.mjs <output.node> <arm64|x64> [--proof]\n");
  process.exit(2);
}
const nodeExecutable = process.execPath;
const nodeInclude = resolve(dirname(nodeExecutable), "../include/node");
mkdirSync(dirname(output), { recursive: true });
const result = spawnSync(
  "xcrun",
  [
    "--sdk",
    "macosx",
    "clang++",
    "-std=c++17",
    "-fobjc-arc",
    "-dynamiclib",
    `-arch`,
    arch === "x64" ? "x86_64" : "arm64",
    "-DNODE_GYP_MODULE_NAME=macosFilePromise",
    ...(proofMode ? ["-DBIGBUD_FILE_PROMISE_PROOF"] : []),
    `-I${nodeInclude}`,
    `-I${scriptDir}`,
    ...sources,
    "-framework",
    "AppKit",
    "-framework",
    "Foundation",
    "-framework",
    "UniformTypeIdentifiers",
    "-undefined",
    "dynamic_lookup",
    "-o",
    output,
  ],
  { cwd: repoRoot, stdio: "inherit" },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
