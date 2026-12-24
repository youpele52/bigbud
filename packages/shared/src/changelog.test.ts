import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { extractWhatsNew } from "./changelog";

const CHANGELOG = `# Changelog

Intro.

## What's new?

- **[Fast **→** search](#search):** Find it. [More](#fixes-2).
- **[Old favourite](#fixes-2):** Still here.

## v2.0.0 (3 January, 2027)

### Search

Read [the fixes](#fixes "Fixes"), [the docs](https://example.com/a_(b)) or [write](mailto:a@example.com).

#### Details

- \`[not a link](nope)\`

### Fixes

- New fix.

## v0.1.615 to v0.1.617 (1 May, 2026)

### Fixes

- Old fix.

## v0.1.0 (sometime)

### Broken

[Relative](./ignored.md)
`.replace("Fast **→** search", "Fast `→` search");

const edit = (from: string, to: string) => {
  expect(CHANGELOG).toContain(from);
  return CHANGELOG.replace(from, to);
};

describe("extractWhatsNew", () => {
  it("extracts highlights, their sections and the rest of the newest release", () => {
    expect(extractWhatsNew(CHANGELOG)).toEqual({
      version: "2.0.0",
      dateLabel: "3 January, 2027",
      highlights: [
        {
          title: "Fast → search",
          summary: "Find it. [More](https://bigbud.app/changelog/#fixes-2).",
          section: {
            id: "search",
            title: "Search",
            markdown: [
              'Read [the fixes](https://bigbud.app/changelog/#fixes "Fixes"), [the docs](https://example.com/a_(b)) or [write](mailto:a@example.com).',
              "#### Details",
              "- `[not a link](nope)`",
            ].join("\n\n"),
          },
        },
        {
          title: "Old favourite",
          summary: "Still here.",
          section: { id: "fixes-2", title: "Fixes", markdown: "- Old fix." },
        },
      ],
      otherSections: [{ id: "fixes", title: "Fixes", markdown: "- New fix." }],
    });
  });

  it("accepts Windows line endings and a curly apostrophe", () => {
    const expected = extractWhatsNew(CHANGELOG);
    expect(extractWhatsNew(CHANGELOG.replaceAll("\n", "\r\n"))).toEqual(expected);
    expect(extractWhatsNew(edit("What's new?", "What’s new?"))).toEqual(expected);
  });

  it("ignores headings and links inside code fences", () => {
    const fence = "```md\n### Fixes\n[x](./y)\n## v9.0.0 (nope)\n```";
    const notes = extractWhatsNew(edit("- New fix.", `- New fix.\n\n${fence}`));
    expect(notes.otherSections).toEqual([
      { id: "fixes", title: "Fixes", markdown: `- New fix.\n\n${fence}` },
    ]);
    expect(notes.highlights[1]?.section.markdown).toBe("- Old fix.");
  });

  it("skips image sources but checks links around images and link definitions", () => {
    const image = "![Shot](./shot.png)";
    const linked = `${image} [![Shot](./shot.png)](#search)\n\n[ref]: #search`;
    expect(extractWhatsNew(edit("- New fix.", linked)).otherSections[0]?.markdown).toBe(
      `${image} [![Shot](./shot.png)](https://bigbud.app/changelog/#search)\n\n[ref]: https://bigbud.app/changelog/#search`,
    );
    expect(() => extractWhatsNew(edit("- New fix.", "[ref]: ./x"))).toThrow(/^Changelog line 22: /);
  });

  it.each([
    ["no What's new", "## What's new?", "## Something else", 1, "heading is missing"],
    [
      "no highlights",
      /- \*\*\[Fast[^]*Still here\.\n/.exec(CHANGELOG)![0],
      "",
      5,
      "has no highlights",
    ],
    ["a malformed highlight", "- **[Old favourite]", "- [Old favourite]", 8, "must look like"],
    ["a wrapped highlight", "Still here.", "Still\nhere.", 9, "must look like"],
    ["an unknown highlight anchor", "(#search):", "(#serach):", 7, '"#serach"'],
    ["a highlight for a release", "(#search):", "(#v200-3-january-2027):", 7, '"###" section'],
    ["an unknown in-page link", '(#fixes "Fixes")', "(#fixes-3)", 14, '"#fixes-3"'],
    ["a relative link", "https://example.com/a_(b)", "/docs", 14, '"/docs"'],
    ["a relative link in a summary", "(#fixes-2).", "(docs/a.md).", 7, '"docs/a.md"'],
    ["an undated release", " (3 January, 2027)", "", 10, "newest release heading"],
    ["an invalid date", "3 January, 2027", "TBD", 10, "newest release heading"],
    ["an invalid version", "v2.0.0", "v2", 10, "newest release heading"],
    [
      "an intro before the sections",
      "### Search\n",
      "Intro.\n\n### Search\n",
      12,
      "must come after",
    ],
    ["an empty section", "- New fix.", "", 20, "is empty"],
  ])("rejects %s with its line number", (_name, from, to, line, message) => {
    const run = () => extractWhatsNew(edit(from, to));
    expect(run).toThrow(`Changelog line ${line}: `);
    expect(run).toThrow(message);
  });

  it("rejects a changelog without a release, or a release without sections", () => {
    const start = CHANGELOG.indexOf("## v2.0.0");
    const old = CHANGELOG.slice(CHANGELOG.indexOf("## v0.1.615"));
    const intro = CHANGELOG.slice(0, start)
      .replaceAll("#search", "#fixes")
      .replaceAll("#fixes-2", "#fixes");
    expect(() => extractWhatsNew(`${intro}## v2.0.0 (3 January, 2027)\n\n${old}`)).toThrow(
      "Changelog line 10: the newest release, v2.0.0, has no sections.",
    );
    expect(() => extractWhatsNew("## What's new?\n\n- **[A](#a):** B\n\n### A\n\nText\n")).toThrow(
      /^Changelog line /,
    );
  });

  it("extracts the real changelog", () => {
    const markdown = readFileSync(new URL("../../../docs/CHANGELOG.md", import.meta.url), "utf8");
    const notes = extractWhatsNew(markdown);
    expect(notes.highlights.length).toBeGreaterThan(0);
    const ids = notes.otherSections.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { section } of notes.highlights) expect(ids).not.toContain(section.id);
  });
});
