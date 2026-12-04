import { describe, expect, it } from "vitest";

import {
  numberDuplicateTitles,
  runningTerminalsSummary,
  type RunningTerminalListRow,
} from "./RunningTerminalList.logic";

const row = (
  order: string,
  title: string,
  extra: Partial<RunningTerminalListRow> = {},
): RunningTerminalListRow => ({
  key: order,
  order,
  title,
  agent: null,
  state: "running",
  detail: null,
  tooltip: null,
  marker: null,
  ...extra,
});

const titles = (sections: RunningTerminalListRow[][]) =>
  sections.map((rows) => rows.map((item) => item.title));

describe("numberDuplicateTitles", () => {
  it("numbers repeated derived names in a stable order, keeping row positions", () => {
    const sections = [[row("t:c", "DevWorld"), row("t:a", "DevWorld"), row("t:b", "api")]];
    expect(titles(numberDuplicateTitles(sections))).toEqual([["DevWorld 2", "DevWorld 1", "api"]]);
    // The same shells in another display order keep the same numbers.
    const reordered = [[row("t:a", "DevWorld"), row("t:b", "api"), row("t:c", "DevWorld")]];
    expect(titles(numberDuplicateTitles(reordered))).toEqual([["DevWorld 1", "api", "DevWorld 2"]]);
  });

  it("numbers across sections and orders numerically", () => {
    const open = [row("t:terminal-2", "DevWorld")];
    const background = [row("t:terminal-10", "DevWorld"), row("t:terminal-1", "DevWorld")];
    expect(titles(numberDuplicateTitles([open, background]))).toEqual([
      ["DevWorld 2"],
      ["DevWorld 3", "DevWorld 1"],
    ]);
  });

  it("never numbers a rename or tab label; numbers derived rows that collide with one", () => {
    const sections = [
      [
        row("t:a", "DevWorld", { fixed: true }),
        row("t:b", "DevWorld"),
        row("t:c", "Terminal 2", { fixed: true }),
      ],
      [row("t:d", "Terminal 2", { fixed: true })],
    ];
    expect(titles(numberDuplicateTitles(sections))).toEqual([
      ["DevWorld", "DevWorld 1", "Terminal 2"],
      ["Terminal 2"],
    ]);
  });

  it("leaves unique names and empty sections alone", () => {
    const only = row("t:a", "app");
    const [first = [], second = []] = numberDuplicateTitles([[only], []]);
    expect(first[0]).toBe(only);
    expect(second).toEqual([]);
  });
});

it("summarises running terminals for Close all", () => {
  expect(runningTerminalsSummary([])).toBe("None are running a process.");
  expect(runningTerminalsSummary(["Build"])).toBe("1 is still running (Build).");
});
