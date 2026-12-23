/**
 * The host's screen grid and the app must agree on every character's width, or restored lines
 * shift. Compares the crate's table (`grid/width.table.rs`) with the installed Unicode 11 addon.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { Unicode11Addon } from "./TerminalRecoveryModel.addons.mjs";

const TABLE = new URL(
  "../../../../../crates/bigbud-terminal/src/terminal_screen/grid/width.table.rs",
  import.meta.url,
);
const FIRST_PRINTABLE = 0xa0;
const LAST_CODE_POINT = 0x10ffff;

type Range = readonly [number, number];
interface WidthProvider {
  wcwidth(codepoint: number): number;
}

function ranges(source: string, name: string): Range[] {
  const body = source.split(`const ${name}:`)[1]?.split("];")[0] ?? "";
  return [...body.matchAll(/\(0x([0-9a-f]+), 0x([0-9a-f]+)\)/g)].map(
    (match) => [Number.parseInt(match[1]!, 16), Number.parseInt(match[2]!, 16)] as const,
  );
}

function addonProvider(): WidthProvider {
  let provider: WidthProvider | undefined;
  const register = (candidate: WidthProvider) => {
    provider = candidate;
  };
  const terminal = { unicode: { register } } as unknown as Parameters<
    Unicode11Addon["activate"]
  >[0];
  new Unicode11Addon().activate(terminal);
  if (!provider) throw new Error("the Unicode 11 addon registered no provider");
  return provider;
}

it("matches the Unicode 11 addon for every printable code point", () => {
  const source = readFileSync(TABLE, "utf8");
  const widths = new Uint8Array(LAST_CODE_POINT + 1).fill(1);
  for (const [name, width] of [
    ["ZERO", 0],
    ["WIDE", 2],
  ] as const) {
    const table = ranges(source, name);
    expect(table.length).toBeGreaterThan(50);
    let previous = 0;
    for (const [low, high] of table) {
      // The crate looks ranges up with a binary search.
      expect(low > previous && high >= low).toBe(true);
      previous = high;
      widths.fill(width, low, high + 1);
    }
  }
  const provider = addonProvider();
  const wrong: string[] = [];
  for (let code = FIRST_PRINTABLE; code <= LAST_CODE_POINT; code++)
    if (provider.wcwidth(code) !== widths[code]) wrong.push(code.toString(16));
  expect(wrong).toEqual([]);
});
