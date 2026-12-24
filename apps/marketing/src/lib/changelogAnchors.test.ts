import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { extractWhatsNew } from "../../../../packages/shared/src/changelog.ts";
import { renderMarkdown } from "../components/shared/markdown-renderer/MarkdownRenderer.render";

/** The app builds changelog anchors itself, so they must match the ones this site renders. */
it("renders every What's new anchor on the changelog page", () => {
  const markdown = readFileSync(new URL("../../../../docs/CHANGELOG.md", import.meta.url), "utf8");
  const { highlights, otherSections } = extractWhatsNew(markdown);
  const { contentHtml } = renderMarkdown(markdown);

  expect(highlights.length).toBeGreaterThan(0);
  for (const { id } of [...highlights.map((highlight) => highlight.section), ...otherSections]) {
    expect(contentHtml).toContain(`<h3 id="${id}"`);
  }
});

it("numbers repeated headings the same way", () => {
  const markdown = [
    "## What's new?",
    "- **[Second](#fixes-more-2):** Summary",
    "## v2.0.0 (3 January, 2027)",
    "### Fixes & _More_",
    "First",
    "## v1.0.0 (2 January, 2027)",
    "### Fixes & More",
    "Second",
  ].join("\n\n");
  const section = extractWhatsNew(markdown).highlights[0]?.section;

  expect(section?.markdown).toBe("Second");
  expect(renderMarkdown(markdown).contentHtml).toContain(
    `id="${section?.id}" class="md-heading md-heading--subsection">Fixes &amp; More<`,
  );
});
