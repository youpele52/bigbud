/**
 * Test-support classification (reviewer decision R1, 27 November 2026).
 *
 * The repository's dot-notation test-support modules (`Foo.fixture.ts`,
 * `Foo.fixtures.ts`, `Foo.testUtils.ts`, `Foo.test.helpers.ts`,
 * `Foo.testInputs.ts`, `Foo.preload.ts` and their dot sub-modules such as
 * `Foo.fixture.linux.sandbox.ts`) are not product code, so the checker skips
 * them. This is a classification, not an allowlist entry: nothing is matched by
 * rule or symbol, and U9's "no `ssh-keygen` allowlist entry" still holds.
 *
 * The name alone is not trusted. A support-named file that product code
 * imports, directly or through another support-named file, is product code and
 * stays scanned. Importers are found by resolving relative import, export,
 * dynamic-import and `require` specifiers within the supplied files only.
 */
import path from "node:path";

import { isSource, isTestPath, stripComments, type SourceFile } from "./rules.ts";

const SUPPORT_SEGMENTS = new Set(["fixture", "fixtures", "testUtils", "testInputs", "preload"]);
const SCRIPT_EXTENSION = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;
const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'`]((?:\.{1,2}\/)[^"'`]+)["'`]/g;

export const isScriptPath = (file: string) => SCRIPT_EXTENSION.test(file);

/** True for a dot-notation test-support module name (not `*.test.*` itself). */
export function isTestSupportPath(file: string): boolean {
  if (!isScriptPath(file) || isTestPath(file)) return false;
  const segments = (file.split("/").at(-1) ?? "").replace(SCRIPT_EXTENSION, "").split(".");
  return segments.some(
    (segment, index) =>
      index > 0 &&
      (SUPPORT_SEGMENTS.has(segment) || (segment === "test" && segments[index + 1] === "helpers")),
  );
}

const moduleKey = (file: string) => path.posix.normalize(file).replace(SCRIPT_EXTENSION, "");

function importedKeys(file: SourceFile): string[] {
  const directory = path.posix.dirname(file.path);
  return [...stripComments(file.content).matchAll(SPECIFIER)].map((match) =>
    moduleKey(path.posix.join(directory, match[1] ?? "")),
  );
}

/**
 * Paths of support-named files that a non-test file reaches through relative
 * imports. Test files and unreached support files never make another file
 * product code.
 */
export function productImportedTestSupport(files: readonly SourceFile[]): Set<string> {
  const support = new Map<string, SourceFile>();
  for (const file of files)
    if (isTestSupportPath(file.path)) support.set(moduleKey(file.path), file);
  const reached = new Set<string>();
  const queue = files.filter(
    (file) =>
      isSource(file.path, file.content) && !isTestPath(file.path) && !isTestSupportPath(file.path),
  );
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const key of importedKeys(next)) {
      const target = support.get(key);
      if (target === undefined || reached.has(target.path)) continue;
      reached.add(target.path);
      queue.push(target);
    }
  }
  return reached;
}
