// Test-only Node module hook: loads repository TypeScript through the TypeScript compiler.
//
// Fixture processes import server source that uses transform-only syntax (parameter
// properties, enums). Node's built-in stripping rejects that syntax, and Node 26 removed both
// `--experimental-transform-types` and `stripTypeScriptTypes({ mode: "transform" })`.
// Preload with `--import` (see `nodeTypeScriptExecArgv.testUtils.ts`) before importing `.ts`.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";

const compilerOptions = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ESNext,
  inlineSourceMap: true,
};

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !/\.m?ts$/.test(url) || url.includes("/node_modules/")) {
      return nextLoad(url, context);
    }
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions,
      fileName: url,
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
