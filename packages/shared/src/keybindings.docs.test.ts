import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_KEYBINDINGS } from "./keybindings.defaults";

const readRepoFile = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

/** Code spans in each cell of the tables under `heading`, one entry per row. */
function tableCodeSpans(markdown: string, heading: string): string[][][] {
  const start = markdown.indexOf(`${heading}\n`);
  if (start < 0) throw new Error(`Missing heading: ${heading}`);
  const section = markdown.slice(start + heading.length).split(/\n#{1,6} /)[0]!;
  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]!)),
    );
}

const isThreadJump = (command: string) => command.startsWith("thread.jump.");
// The docs write the nine jump shortcuts as one "first … last" row.
const documentedDefaults = DEFAULT_KEYBINDINGS.filter(
  ({ command }) => !isThreadJump(command) || /\.[19]$/.test(command),
);

function websiteLabel(key: string, platform: "mac" | "other"): string {
  const names: Record<string, string> =
    platform === "mac"
      ? { mod: "Cmd", alt: "Option", shift: "Shift" }
      : { mod: "Ctrl", alt: "Alt", shift: "Shift" };
  const parts = key.split("+");
  const modifiers = ["mod", "alt", "shift"].filter((modifier) => parts.includes(modifier));
  return [...modifiers.map((modifier) => names[modifier]!), parts.at(-1)!.toUpperCase()].join(
    " + ",
  );
}

describe("documented default shortcuts", () => {
  it("lists exactly the defaults in docs/KEYBINDINGS.md", () => {
    const documented = tableCodeSpans(readRepoFile("docs/KEYBINDINGS.md"), "## Defaults").flatMap(
      ([keys = [], commands = []]) => keys.map((key, index) => `${key} ${commands[index]}`),
    );
    expect(documented.toSorted()).toEqual(
      documentedDefaults.map(({ key, command }) => `${key} ${command}`).toSorted(),
    );
  });

  it("lists every default shortcut on the website docs page", () => {
    const rows = tableCodeSpans(
      readRepoFile("apps/marketing/src/components/page-specific/docs/_docs-content.md"),
      "### 6. Keyboard shortcuts",
    );
    for (const [column, platform] of [
      [0, "mac"],
      [1, "other"],
    ] as const) {
      const listed = new Set(rows.flatMap((row) => row[column] ?? []));
      const missing = documentedDefaults
        .map(({ key }) => websiteLabel(key, platform))
        .filter((label) => !listed.has(label));
      expect(missing).toEqual([]);
    }
  });
});
