import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runQualification, type QualificationMode } from "./qualification.ts";

const modes: ReadonlyArray<string> = ["update", "quit", "fail"];
const { values } = parseArgs({
  options: {
    tool: { type: "string" },
    home: { type: "string" },
    launcher: { type: "string" },
    mode: { type: "string", default: "update" },
    watch: { type: "string", multiple: true, default: [] },
  },
});
const { tool, home, launcher, mode, watch } = values;
if (!tool || !/^[a-z_]+$/.test(tool) || !home || !launcher || !modes.includes(mode))
  throw new Error(
    "Expected --tool <worker tool name> --home <disposable home> --launcher <path inside it> [--mode update|quit|fail] [--watch <file>]",
  );
const worker = fileURLToPath(
  new URL("../../../../target/debug/bigbud-maintenance", import.meta.url),
);
const report = await runQualification({
  tool,
  home: resolve(home),
  launcher: resolve(launcher),
  mode: mode as QualificationMode,
  watch: watch.map((path) => resolve(path)),
  worker,
});
console.log(JSON.stringify(report, null, 2));
