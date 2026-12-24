import type { CommandTestSummary } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import { createHash } from "node:crypto";
import type { ProviderSession } from "@bigbud/contracts/orchestration/provider.ts";
import { commandTestFile } from "@bigbud/shared/workLogPresentation";
import { asObject } from "./Adapter.types.ts";

export type TestSessionLookup = () =>
  | Pick<ProviderSession, "cwd" | "providerRuntimeExecutionTargetId" | "workspaceExecutionTargetId">
  | undefined;

function firstFailureLocation(
  command: string,
  cwd: unknown,
  file: unknown,
  line: unknown,
  lookup?: TestSessionLookup,
) {
  if (typeof line !== "number" || typeof cwd !== "string" || typeof file !== "string") return;
  const session = lookup?.();
  const target = session?.workspaceExecutionTargetId;
  if (!target || target !== session?.providerRuntimeExecutionTargetId || cwd !== session.cwd)
    return;
  const candidate = commandTestFile(command, cwd, target, line);
  const reportedPath = /^[A-Za-z]:[\\/]/.test(file) ? file.replaceAll("\\", "/") : file;
  if (!candidate || candidate.path !== reportedPath) return;
  return { line, binding: createHash("sha256").update(candidate.bindingInput).digest("hex") };
}

// Codex quotes the command argv for display. Only unwrap one known shell with
// one quoted argument. The same strict runner grammar still checks the entire body.
const quotedUnixShell = /^(?:(?:\/usr)?\/bin\/)?(?:bash|sh|zsh) -l?c (['"])([^'"\r\n]+)\1$/;
const quotedPowerShell =
  /^(?:(?:pwsh|powershell)(?:\.exe)?|"[a-z]:\\Program Files\\PowerShell\\7\\pwsh\.exe")(?: -NoProfile)? -Command (['"])([^'"\r\n]+)\1$/i;

// Only a directly invoked runner and a complete, small JSON stdout report. Never open
// report paths, parse shell pipelines, or propagate test names, stacks or captured output.
const directVitest =
  /^(?:(?:bun run|npx|pnpm exec|pnpm|yarn) )?(?:\.\/node_modules\/\.bin\/)?vitest run(?: [\w./=@:-]+)*$/;

export function codexTestSummary(
  item: Record<string, unknown>,
  lookup?: TestSessionLookup,
): CommandTestSummary | undefined {
  const { command: raw, aggregatedOutput, status, exitCode } = item;
  if (
    item.type !== "commandExecution" ||
    typeof raw !== "string" ||
    raw.length > 2048 ||
    !raw.includes("vitest run")
  )
    return;
  const command = quotedUnixShell.exec(raw)?.[2] ?? quotedPowerShell.exec(raw)?.[2] ?? raw;
  if (
    !directVitest.test(command) ||
    !/ --reporter(?:=| )json(?: |$)/.test(command) ||
    typeof aggregatedOutput !== "string" ||
    aggregatedOutput.length > 128 * 1024 ||
    (status !== "completed" && status !== "failed")
  )
    return;

  let report: Record<string, unknown> | undefined;
  try {
    // Vitest 5 writes JSON to a file by default and appends this receipt even for stdout.
    const json = / --outputFile(?:=| )\/dev\/stdout(?: |$)/.test(command)
      ? aggregatedOutput.trimEnd().replace(/JSON report written to \/dev\/stdout$/, "")
      : aggregatedOutput;
    report = asObject(JSON.parse(json));
  } catch {
    return;
  }
  if (!report || !Array.isArray(report.testResults)) return;
  let failedFile: unknown;
  let failedLine: unknown;
  let passed = 0,
    failed = 0,
    pending = 0,
    todo = 0;
  for (const result of report.testResults) {
    const suite = asObject(result);
    if (!suite || !Array.isArray(suite.assertionResults)) return;
    const before = failed;
    for (const assertion of suite.assertionResults) {
      switch (asObject(assertion)?.status) {
        case "passed":
          passed++;
          break;
        case "failed":
          if (failed === 0) {
            failedFile = suite.name;
            failedLine = asObject(asObject(assertion)?.location)?.line;
          }
          failed++;
          break;
        case "skipped":
        case "pending":
          pending++;
          break;
        case "todo":
          todo++;
          break;
        default:
          return;
      }
    }
    // Reject collection failures and unfinished suites: counts alone would mislead.
    if (suite.status !== (failed > before ? "failed" : "passed")) return;
  }
  const total = passed + failed + pending + todo;
  if (
    total === 0 ||
    total !== report.numTotalTests ||
    passed !== report.numPassedTests ||
    failed !== report.numFailedTests ||
    pending !== report.numPendingTests ||
    todo !== report.numTodoTests ||
    report.success !== (failed === 0) ||
    (status === "failed") !== failed > 0 ||
    (exitCode != null && (!Number.isSafeInteger(exitCode) || (exitCode === 0) !== report.success))
  )
    return;
  const failureLocation = firstFailureLocation(command, item.cwd, failedFile, failedLine, lookup);
  return {
    passed,
    failed,
    skipped: pending + todo,
    ...(failureLocation ? { failureLocation } : {}),
  };
}
