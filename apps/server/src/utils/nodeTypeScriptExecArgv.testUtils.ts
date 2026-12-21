/**
 * Node arguments for test fixture processes that import server TypeScript source directly.
 *
 * Preloads a compiler-backed module hook instead of `--experimental-transform-types`, which
 * newer Node releases reject as a bad option. Behaves the same on every supported Node.
 */
export const NODE_TYPESCRIPT_EXEC_ARGV: ReadonlyArray<string> = [
  "--import",
  new URL("./nodeTypeScript.testHook.mjs", import.meta.url).href,
];
