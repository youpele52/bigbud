/**
 * E4d windowed highlighting for large files (Zed-like): only blocks of lines around the
 * viewport are tokenised, each on its own (a construct that spans a block boundary, such as a
 * long comment, can colour differently near the boundary). A block holds at most
 * `HIGHLIGHT_WINDOW_CHARS` of text; the rest of a longer block stays plain. Blocks are cached
 * by their text, so scrolling back and editing one line re-tokenise only what changed.
 *
 * @module FilePreview.largeText.highlight
 */
import type { ThemedToken } from "@pierre/diffs";
import { useEffect, useState } from "react";

import { getHighlighterPromise } from "../chat/common/SyntaxHighlightedCode";
import { fnv1a32, type DiffThemeName } from "../../lib/diffRendering";
import { LRUCache } from "../../lib/lruCache";
import { lineBounds, type LineStarts } from "./FilePreview.largeEdit.logic";

export const HIGHLIGHT_BLOCK_LINES = 64;
export const HIGHLIGHT_WINDOW_CHARS = 16 * 1024;

export type LineTokens = readonly ThemedToken[];
const cache = new LRUCache<readonly LineTokens[]>(256, 32 * 1024 * 1024);

interface Block {
  readonly first: number;
  readonly lines: readonly string[];
  readonly key: string;
}

/** The text of each block that meets `first..last`, capped per block. */
export function highlightBlocks(
  contents: string,
  starts: LineStarts,
  first: number,
  last: number,
  language: string,
  themeName: DiffThemeName,
): Block[] {
  const blocks: Block[] = [];
  const firstBlock = Math.floor(first / HIGHLIGHT_BLOCK_LINES) * HIGHLIGHT_BLOCK_LINES;
  for (let block = firstBlock; block < last; block += HIGHLIGHT_BLOCK_LINES) {
    const lines: string[] = [];
    let chars = 0;
    for (let line = block; line < Math.min(starts.length, block + HIGHLIGHT_BLOCK_LINES); line++) {
      const { start, end } = lineBounds(contents, starts, line);
      if (chars + (end - start) > HIGHLIGHT_WINDOW_CHARS) break;
      lines.push(contents.slice(start, end).replace(/\r$/, ""));
      chars += end - start + 1;
    }
    const text = lines.join("\n");
    blocks.push({
      first: block,
      lines,
      key: `${language}:${themeName}:${fnv1a32(text).toString(36)}:${text.length}`,
    });
  }
  return blocks;
}

/** Tokens per line for the visible blocks; lines missing from the map render plain. */
export function useWindowHighlight(input: {
  readonly contents: string;
  readonly starts: LineStarts;
  readonly first: number;
  readonly last: number;
  readonly language: string;
  readonly themeName: DiffThemeName;
  readonly enabled: boolean;
}): ReadonlyMap<number, LineTokens> {
  const { contents, starts, first, last, language, themeName, enabled } = input;
  const [version, setVersion] = useState(0);
  const blocks = enabled ? highlightBlocks(contents, starts, first, last, language, themeName) : [];
  const missing = blocks.filter((block) => cache.get(block.key) === null);
  const missingKey = missing.map((block) => block.key).join("|");

  useEffect(() => {
    if (!missingKey) return;
    let active = true;
    void getHighlighterPromise(language).then((highlighter) => {
      for (const block of missing) {
        if (!active) return;
        if (cache.get(block.key) !== null) continue;
        let tokens: readonly LineTokens[];
        try {
          tokens = highlighter.codeToTokensBase(block.lines.join("\n"), {
            lang: language as never,
            theme: themeName,
          });
        } catch {
          tokens = [];
        }
        cache.set(block.key, tokens, block.lines.join("").length * 8 + 64);
      }
      if (active) setVersion((value) => value + 1);
    });
    return () => {
      active = false;
    };
    // `missing` is fully described by `missingKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingKey, language, themeName]);

  const byLine = new Map<number, LineTokens>();
  void version;
  for (const block of blocks) {
    const tokens = cache.get(block.key);
    tokens?.forEach((line, index) => byLine.set(block.first + index, line));
  }
  return byLine;
}
