import { readFile, lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseAllowlist } from "./allowlist.ts";
import { checkStructural } from "./check.ts";
import type { SourceFile } from "./rules.ts";
import { isScriptPath } from "./testSupport.ts";

const MAX_FILES = 5_000;
const MAX_CONTEXT_FILES = 20_000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  "coverage",
  ".turbo",
]);

function usage(): never {
  throw new Error(
    "Usage: bun run verify.ts <path> [<path> ...] [--allowlist <allowlist.json>] [--import-context <path> ...]",
  );
}

function normalize(root: string, absolute: string) {
  const relative = path.relative(root, absolute);
  return (relative.startsWith("..") ? absolute : relative).replaceAll("\\", "/");
}

interface Budget {
  count: number;
  readonly limit: number;
  /** Import-context reads keep only script files; scan inputs keep every file. */
  readonly scriptsOnly: boolean;
}

async function collect(root: string, target: string, files: SourceFile[], budget: Budget) {
  const absolute = path.resolve(root, target);
  const info = await lstat(absolute).catch((cause: unknown) => {
    throw new Error(`Input path is missing or unreadable: ${target}`, { cause });
  });
  if (info.isSymbolicLink())
    throw new Error(`Input path is a symlink; pass its real target: ${target}`);
  if (info.isDirectory()) {
    for (const entry of (await readdir(absolute)).toSorted()) {
      if (SKIP_DIRS.has(entry)) continue;
      await collect(root, path.join(absolute, entry), files, budget);
    }
    return;
  }
  if (!info.isFile()) throw new Error(`Input path is not a file or directory: ${target}`);
  if (budget.scriptsOnly && !isScriptPath(absolute)) return;
  budget.count += 1;
  if (budget.count > budget.limit) throw new Error(`Input exceeds the ${budget.limit}-file limit`);
  if (info.size > MAX_FILE_BYTES) throw new Error(`Input file exceeds the 2 MiB limit: ${target}`);
  files.push({ path: normalize(root, absolute), content: await readFile(absolute, "utf8") });
}

/** Removes every `<flag> <value>` pair from `args` and returns the values. */
function takeFlag(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let index = args.indexOf(flag); index >= 0; index = args.indexOf(flag)) {
    const value = args[index + 1];
    if (!value || value.startsWith("--")) usage();
    values.push(value);
    args.splice(index, 2);
  }
  return values;
}

async function main(args: string[]) {
  const root = process.cwd();
  const allowlists = takeFlag(args, "--allowlist");
  if (allowlists.length > 1) usage();
  const allowlistPath =
    allowlists[0] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "allowlist.json");
  const contexts = takeFlag(args, "--import-context");
  if (args.length === 0) usage();
  const files: SourceFile[] = [];
  const budget: Budget = { count: 0, limit: MAX_FILES, scriptsOnly: false };
  for (const target of args) await collect(root, target, files, budget);
  // R1: test-support files are skipped only against a named import context.
  const importContext: SourceFile[] = [];
  const contextBudget: Budget = { count: 0, limit: MAX_CONTEXT_FILES, scriptsOnly: true };
  for (const target of contexts) await collect(root, target, importContext, contextBudget);
  const allowlist = parseAllowlist(JSON.parse(await readFile(allowlistPath, "utf8")) as unknown);
  const report = checkStructural(files, allowlist, contexts.length > 0 ? { importContext } : {});
  console.log(JSON.stringify(report, null, 2));
  if (report.summary.violations > 0) process.exitCode = 1;
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid structural input");
  process.exitCode = 1;
}
