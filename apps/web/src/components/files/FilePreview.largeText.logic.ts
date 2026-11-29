import { FILE_PREVIEW_LINE_HEIGHT, getPreviewScrollTop } from "./FilePreview.logic";

/**
 * Above this many characters a preview uses the bounded plain view: no syntax highlighting,
 * no per-line components, only the visible lines in the DOM. Every file the old 5 MiB
 * preview could show keeps the full view; windowed highlighting and editing are E4d.
 */
export const LARGE_FILE_PREVIEW_CHARS = 5 * 1024 * 1024;
/** Browsers cap an element's height (~33.5M px in Chromium); stay well below it. */
export const LARGE_TEXT_MAX_SCROLL_HEIGHT = 15_000_000;
/**
 * The most characters one row renders. A minified or single-line file of many megabytes
 * would otherwise put the whole text into one DOM node; the rest is marked as cut.
 */
export const LARGE_TEXT_LINE_MAX_CHARS = 32 * 1024;

export function isLargeFilePreview(contents: string): boolean {
  return contents.length > LARGE_FILE_PREVIEW_CHARS;
}

/** Start offsets of every line, in one pass (two for very large files: count, then fill). */
export function lineStarts(contents: string): Uint32Array | Float64Array {
  let count = 1;
  for (let index = contents.indexOf("\n"); index >= 0; index = contents.indexOf("\n", index + 1))
    count += 1;
  const starts = contents.length < 2 ** 32 ? new Uint32Array(count) : new Float64Array(count);
  let line = 1;
  for (let index = contents.indexOf("\n"); index >= 0; index = contents.indexOf("\n", index + 1))
    starts[line++] = index + 1;
  return starts;
}

/** The capped scroll height, and how much each scrolled pixel moves through the lines. */
export function largeTextScale(lineCount: number, viewHeight: number) {
  const fullHeight = lineCount * FILE_PREVIEW_LINE_HEIGHT;
  const height = Math.min(fullHeight, LARGE_TEXT_MAX_SCROLL_HEIGHT);
  // Past the height cap, scrolling maps proportionally onto lines.
  const scale =
    height > viewHeight ? Math.max(1, (fullHeight - viewHeight) / (height - viewHeight)) : 1;
  return { height, scale };
}

/** The large view's `scrollTop` that centres `line`, through the view's scale. */
export function largeTextScrollTop(
  line: number,
  lineCount: number,
  viewHeight: number,
): number | null {
  const virtualTop = getPreviewScrollTop(line, lineCount, viewHeight);
  if (virtualTop === null) return null;
  return virtualTop / largeTextScale(lineCount, viewHeight).scale;
}

/**
 * One row's text, cut at `LARGE_TEXT_LINE_MAX_CHARS` (one fewer rather than splitting a
 * surrogate pair); `hidden` is how many UTF-16 units were left out.
 */
export function clipLargeLine(contents: string, start: number, end: number) {
  if (end - start <= LARGE_TEXT_LINE_MAX_CHARS)
    return { text: contents.slice(start, end), hidden: 0 };
  let cut = start + LARGE_TEXT_LINE_MAX_CHARS;
  const last = contents.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return { text: contents.slice(start, cut), hidden: end - cut };
}

/** E4d: the large view's one-time notice (no mode switch; dismissed once per session). */
export const LARGE_VIEW_NOTICE =
  "Large file: colours cover the lines on screen, and annotations are off.";

/** The loader's label; with E4d parts, how much of the text has arrived. */
export function previewLoadingLabel(
  progress: { readonly done: number; readonly total: number } | undefined,
): string {
  if (!progress || progress.total <= 0) return "Loading file preview...";
  return `Loading file preview... ${Math.floor((progress.done / progress.total) * 100)}%`;
}
