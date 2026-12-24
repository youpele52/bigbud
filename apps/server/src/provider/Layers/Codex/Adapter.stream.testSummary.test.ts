import { describe, expect, it } from "vitest";
import { codexTestSummary } from "./Adapter.stream.testSummary.ts";

const report = {
  success: false,
  numTotalTests: 4,
  numFailedTests: 1,
  numPassedTests: 1,
  numPendingTests: 1,
  numTodoTests: 1,
  testResults: [
    {
      status: "failed",
      assertionResults: ["passed", "failed", "pending", "todo"].map((status) => ({
        status,
        fullName: "private-sentinel",
      })),
    },
  ],
};
const item = {
  type: "commandExecution",
  command: "bun run vitest run --reporter json",
  status: "failed",
  exitCode: 1,
  aggregatedOutput: JSON.stringify(report),
};

describe("Codex Vitest report", () => {
  it("binds a failed assertion to its named test file without storing paths or test names", () => {
    const cwd = "/sandbox/project";
    const command = `${item.command} src/parser.test.ts`;
    const suite = { ...report.testResults[0]!, name: `${cwd}/src/parser.test.ts` };
    const aggregatedOutput = JSON.stringify({
      ...report,
      testResults: [
        {
          ...suite,
          assertionResults: suite.assertionResults.map(({ status, fullName }) => ({
            status,
            fullName,
            location: { line: 42, column: 8 },
          })),
        },
      ],
    });
    const source = { ...item, command, cwd, aggregatedOutput };
    const context = () => ({
      cwd,
      workspaceExecutionTargetId: "local",
      providerRuntimeExecutionTargetId: "local",
    });
    const summary = codexTestSummary(source, context);
    expect(summary?.failureLocation).toEqual({
      line: 42,
      binding: "b40fb2b3b3309b4aa8644912707cb3931434dc949aa09d5277599115351d12e7",
    });
    expect(JSON.stringify(summary)).not.toMatch(/sandbox|parser|private-sentinel/);
    for (const wrapped of [
      `/bin/zsh -lc '${command}'`,
      `bash -c "${command}"`,
      `/usr/bin/sh -c '${command}'`,
      `pwsh -NoProfile -Command '${command}'`,
      String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -Command '${command}'`,
    ]) {
      expect(codexTestSummary({ ...source, command: wrapped }, context)).toEqual(summary);
    }
    for (const wrapped of [
      `/bin/zsh -lc '${command}' extra`,
      `sh script -c '${command}'`,
      `/bin/bash -c '${command}; echo ok'`,
      `sh -c '${command} $(pwd)'`,
      `sh -c '${command}' | cat`,
      `other -lc '${command}'`,
      `bash -c '${command}'\n`,
    ]) {
      expect(codexTestSummary({ ...source, command: wrapped }, context)).toBeUndefined();
    }
    expect(codexTestSummary(source)?.failureLocation).toBeUndefined();
    const withRoot = (root: string, file: string) =>
      codexTestSummary(
        {
          ...source,
          cwd: root,
          aggregatedOutput: aggregatedOutput.replace(
            JSON.stringify(suite.name),
            JSON.stringify(file),
          ),
        },
        () => ({ ...context(), cwd: root }),
      );
    expect(withRoot("/sandbox\\project", suite.name)?.failureLocation).toBeUndefined();
    expect(withRoot(cwd, "/sandbox\\project/src/parser.test.ts")?.failureLocation).toBeUndefined();
    expect(withRoot("C:\\work", "C:\\work\\src\\parser.test.ts")?.failureLocation?.line).toBe(42);
    expect(
      codexTestSummary(source, () => ({ ...context(), cwd: "/other" }))?.failureLocation,
    ).toBeUndefined();
    expect(
      codexTestSummary(source, () => ({ ...context(), workspaceExecutionTargetId: "ssh" }))
        ?.failureLocation,
    ).toBeUndefined();
    for (const other of [
      "../parser.test.ts",
      "/sandbox/project/src/parser.test.ts",
      "src/other.test.ts",
      "src/parser.test.ts extra.test.ts",
    ]) {
      expect(
        codexTestSummary({ ...source, command: `${item.command} ${other}` }, context)
          ?.failureLocation,
      ).toBeUndefined();
    }
  });
  it("returns only counts, with skipped and todo tests grouped", () => {
    expect(codexTestSummary(item)).toEqual({ passed: 1, failed: 1, skipped: 2 });
  });
  it("accepts Vitest 5's exact stdout receipt only for explicitly redirected JSON", () => {
    const aggregatedOutput = `${item.aggregatedOutput}JSON report written to /dev/stdout\n`;
    expect(codexTestSummary({ ...item, aggregatedOutput })).toBeUndefined();
    const command = `${item.command} --outputFile=/dev/stdout`;
    expect(codexTestSummary({ ...item, command, aggregatedOutput })).toEqual({
      passed: 1,
      failed: 1,
      skipped: 2,
    });
    expect(
      codexTestSummary({ ...item, command, aggregatedOutput: `${aggregatedOutput}extra` }),
    ).toBeUndefined();
  });
  it.each([
    { command: "echo vitest run --reporter=json" },
    { command: "vitest run --reporter=json | cat" },
    { command: "vitest run" },
    { type: "fileChange" },
    { status: "completed" },
    { exitCode: 0 },
    { aggregatedOutput: "{" },
    { aggregatedOutput: " ".repeat(131072) + item.aggregatedOutput },
    ...[
      { success: true },
      { numFailedTests: 2 },
      { numTotalTests: 5 },
      { testResults: [null] },
      { testResults: [{ status: "failed", assertionResults: [] }, ...report.testResults] },
    ].map((overrides) => ({ aggregatedOutput: JSON.stringify({ ...report, ...overrides }) })),
  ])("rejects unrelated, truncated and inconsistent evidence %#", (overrides) => {
    expect(codexTestSummary({ ...item, ...overrides })).toBeUndefined();
  });
});
