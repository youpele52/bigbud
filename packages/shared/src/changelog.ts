import { resolveReleaseVersion } from "./releaseChannel.ts";

const CHANGELOG_PAGE_URL = "https://bigbud.app/changelog/";

export interface WhatsNewSection {
  id: string;
  title: string;
  markdown: string;
}

export interface WhatsNewHighlight {
  title: string;
  summary: string;
  section: WhatsNewSection;
}

export interface WhatsNewNotes {
  /** Release version without the leading `v`, for example `0.5.0`. */
  version: string;
  /** Release date as written in the changelog, for example `24 December, 2026`. */
  dateLabel: string;
  highlights: WhatsNewHighlight[];
  /** Sections of the newest release that no highlight links to. */
  otherSections: WhatsNewSection[];
}

interface Heading {
  id: string;
  level: number;
  text: string;
  /** Zero-based index into the changelog's lines. */
  line: number;
}

interface ChangelogDocument {
  lines: string[];
  /** Whether each line belongs to a code fence, including the fence markers. */
  fenced: boolean[];
  headings: Heading[];
  ids: ReadonlySet<string>;
}

const WHATS_NEW_PATTERN = /^what['’]s new\?$/i;
const HIGHLIGHT_PATTERN = /^-\s+\*\*\[([^\]]+)\]\(#([^)\s]+)\):\*\*\s+(\S.*)$/;
const RELEASE_PATTERN = /^v(\S+)\s+\(([^)]+)\)$/;
const ABSOLUTE_LINK_PATTERN = /^(?:https?:\/\/|mailto:)[^\s/]/i;
const REFERENCE_LINK_PATTERN = /^(\s*\[[^\]]+\]:\s*)(<[^>]*>|\S+)/;
/** Code spans and images are matched first so that they are skipped, not read as links. */
const INLINE_LINK_PATTERN =
  /(`+)(?!`).*?(?<!`)\1(?!`)|!\[[^\]]*\]\([^)]*\)|(\]\(\s*)(<[^>]*>|(?:[^\s()]|\([^\s()]*\))*)/g;

function fail(line: number, message: string): never {
  throw new Error(`Changelog line ${line + 1}: ${message}`);
}

function plainText(value: string): string {
  return value.replace(/[`*_]/g, "").trim();
}

/** Keep in step with `slugifyHeading` in the marketing site's `MarkdownRenderer.render.ts`. */
function slugifyHeading(value: string): string {
  return value
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

/** Repeated anchors are numbered across the whole file, as the website does. */
function parseDocument(markdown: string): ChangelogDocument {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const fenced: boolean[] = [];
  const headings: Heading[] = [];
  const slugCounts = new Map<string, number>();
  let inFence = false;

  for (const [line, rawLine] of lines.entries()) {
    const trimmed = rawLine.trim();
    const isFenceMarker = trimmed.startsWith("```");
    fenced.push(inFence || isFenceMarker);
    if (isFenceMarker) inFence = !inFence;
    if (fenced[line]) continue;

    const match = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (!match) continue;
    const level = match[1]!.length;
    const text = match[2]!;
    const slug = slugifyHeading(text) || `section-${level}`;
    const count = (slugCounts.get(slug) ?? 0) + 1;
    slugCounts.set(slug, count);
    headings.push({ id: count === 1 ? slug : `${slug}-${count}`, level, text, line });
  }

  return { lines, fenced, headings, ids: new Set(headings.map((heading) => heading.id)) };
}

function resolveLink(document: ChangelogDocument, rawHref: string, line: number): string {
  const href = rawHref.replace(/^<(.*)>$/, "$1");
  if (href.startsWith("#")) {
    if (!document.ids.has(href.slice(1))) fail(line, `no heading matches the link "${href}".`);
    return `${CHANGELOG_PAGE_URL}${href}`;
  }
  if (!ABSOLUTE_LINK_PATTERN.test(href)) {
    fail(line, `the link "${href}" must be a full https:, http: or mailto: address.`);
  }
  return rawHref;
}

function resolveLinks(document: ChangelogDocument, text: string, line: number): string {
  const reference = REFERENCE_LINK_PATTERN.exec(text);
  if (reference) {
    const [matched, prefix, href] = reference;
    return `${prefix}${resolveLink(document, href!, line)}${text.slice(matched.length)}`;
  }
  return text.replace(
    INLINE_LINK_PATTERN,
    (matched: string, _ticks: string | undefined, prefix?: string, href?: string) =>
      prefix === undefined ? matched : `${prefix}${resolveLink(document, href ?? "", line)}`,
  );
}

/** Line index just after a heading's block, which ends at the next heading of its level or above. */
function blockEnd(document: ChangelogDocument, heading: Heading): number {
  const next = document.headings.find(
    (candidate) => candidate.line > heading.line && candidate.level <= heading.level,
  );
  return next?.line ?? document.lines.length;
}

function readSection(document: ChangelogDocument, heading: Heading): WhatsNewSection {
  const start = heading.line + 1;
  const markdown = document.lines
    .slice(start, blockEnd(document, heading))
    .map((text, offset) =>
      document.fenced[start + offset] ? text : resolveLinks(document, text, start + offset),
    )
    .join("\n")
    .trim();
  if (!markdown) fail(heading.line, `the section "${heading.text}" is empty.`);
  return { id: heading.id, title: plainText(heading.text), markdown };
}

function readHighlights(document: ChangelogDocument, whatsNew: Heading): WhatsNewHighlight[] {
  const highlights: WhatsNewHighlight[] = [];
  const end = blockEnd(document, whatsNew);

  for (let line = whatsNew.line + 1; line < end; line += 1) {
    const text = document.lines[line]!.trimEnd();
    if (!text) continue;
    const match = HIGHLIGHT_PATTERN.exec(text);
    if (!match) fail(line, 'a highlight must look like "- **[Title](#anchor):** Summary".');

    const [, title, anchor, summary] = match;
    const target = document.headings.find((heading) => heading.id === anchor);
    if (!target) fail(line, `no heading matches the highlight link "#${anchor}".`);
    if (target.level !== 3) {
      fail(line, `the highlight link "#${anchor}" must point to a "###" section.`);
    }
    highlights.push({
      title: plainText(title!),
      summary: resolveLinks(document, summary!, line),
      section: readSection(document, target),
    });
  }

  if (highlights.length === 0) fail(whatsNew.line, '"What\'s new?" has no highlights.');
  return highlights;
}

/**
 * Extract the "What's new?" highlights and the newest release from the changelog. Older releases
 * only act as block boundaries and link targets, so their format is not checked.
 *
 * @throws An error naming the changelog line when the text it needs is malformed.
 */
export function extractWhatsNew(markdown: string): WhatsNewNotes {
  const document = parseDocument(markdown);
  const topHeadings = document.headings.filter((heading) => heading.level === 2);

  const whatsNew = topHeadings.find((heading) => WHATS_NEW_PATTERN.test(heading.text));
  if (!whatsNew) fail(0, 'the "## What\'s new?" heading is missing.');
  const highlights = readHighlights(document, whatsNew);

  const release = topHeadings.find((heading) => heading !== whatsNew);
  if (!release) fail(whatsNew.line, 'no release follows "What\'s new?".');
  const releaseMatch = RELEASE_PATTERN.exec(release.text);
  const version = releaseMatch && resolveReleaseVersion(releaseMatch[1]!)?.version;
  const dateLabel = releaseMatch?.[2]?.trim() ?? "";
  if (!version || Number.isNaN(Date.parse(dateLabel))) {
    fail(
      release.line,
      'the newest release heading must look like "## v1.2.3 (24 December, 2026)".',
    );
  }

  const releaseEnd = blockEnd(document, release);
  const sections = document.headings.filter(
    (heading) => heading.level === 3 && heading.line > release.line && heading.line < releaseEnd,
  );
  if (sections.length === 0)
    fail(release.line, `the newest release, v${version}, has no sections.`);
  // The dialog shows sections only, so an intro would silently go missing.
  for (let line = release.line + 1; line < sections[0]!.line; line += 1) {
    if (document.lines[line]!.trim()) {
      fail(line, `text in v${version} must come after its first "###" heading.`);
    }
  }

  const highlighted = new Set(highlights.map((highlight) => highlight.section.id));
  return {
    version,
    dateLabel,
    highlights,
    otherSections: sections
      .filter((heading) => !highlighted.has(heading.id))
      .map((heading) => readSection(document, heading)),
  };
}
