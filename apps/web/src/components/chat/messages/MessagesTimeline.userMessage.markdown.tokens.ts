import type { ParsedTerminalContextEntry } from "~/lib/terminalContext";
import {
  splitPromptIntoComposerSegments,
  type ComposerPromptSegment,
} from "../../../logic/composer";
import { formatInlineTerminalContextLabel } from "../common/userMessageTerminalContexts";

type MentionSegment = Extract<ComposerPromptSegment, { type: "mention" }>;

export type UserMessageToken =
  | { kind: "mention"; raw: string; segment: MentionSegment }
  | { kind: "terminal"; raw: string; context: ParsedTerminalContextEntry };

// Unicode noncharacters: never valid in text, and Markdown treats them as ordinary letters.
const TOKEN_START = "\uFDD0";
const TOKEN_END = "\uFDD1";
const DIGIT_BASE = 0xfdd2;
const TOKEN_PATTERN = /\uFDD0([\uFDD2-\uFDDB]+)\uFDD1/g;
/** List bullets and quote markers, whose `*` does not open formatting. */
const LINE_MARKERS_PATTERN = /^(?:[ \t]*(?:>|(?:[-*+]|\d+[.)])[ \t]))+/;
const ENCODED_TOKEN_PATTERN = /%EF%B7%90(?:%EF%B7%9[2-9AB])+%EF%B7%91/g;

function encodeToken(index: number): string {
  const digits = Array.from(String(index), (digit) =>
    String.fromCharCode(DIGIT_BASE + Number(digit)),
  );
  return `${TOKEN_START}${digits.join("")}${TOKEN_END}`;
}

function decodeToken(encoded: string): number {
  return Number(Array.from(encoded, (char) => char.charCodeAt(0) - DIGIT_BASE).join(""));
}

/** Splits masked text into literal text and token indexes. */
export function splitUserMessageTokens(
  text: string,
  tokenCount: number,
): Array<string | { index: number }> {
  const parts: Array<string | { index: number }> = [];
  let cursor = 0;
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const index = decodeToken(match[1] ?? "");
    if (index >= tokenCount) continue;
    if (match.index > cursor) parts.push(text.slice(cursor, match.index));
    parts.push({ index });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

export function restoreUserMessageTokens(
  text: string,
  tokens: ReadonlyArray<UserMessageToken>,
): string {
  // Link targets arrive percent-encoded.
  const decoded = text.replace(ENCODED_TOKEN_PATTERN, (encoded) => decodeURIComponent(encoded));
  return splitUserMessageTokens(decoded, tokens.length)
    .map((part) => (typeof part === "string" ? part : (tokens[part.index]?.raw ?? "")))
    .join("");
}

/**
 * Mentions run to the next whitespace, so they can swallow the marker that closes surrounding
 * formatting ("`see @file`", "**ask @agent::review**"). Give that marker back to Markdown.
 */
function mentionEnd(rawValue: string, precedingLine: string): number {
  const backtick = rawValue.indexOf("`");
  const end = backtick === -1 ? rawValue.length : backtick;
  const closing = /([*~]+)[.,;:!?)]*$/.exec(rawValue.slice(0, end));
  if (!closing?.[1]) return end;
  const content = precedingLine.replace(LINE_MARKERS_PATTERN, "");
  const isOpen = (content.split(closing[1]).length - 1) % 2 === 1;
  return isOpen ? closing.index : end;
}

/** Hides mentions and terminal labels from the Markdown parser, which could otherwise split them. */
export function maskUserMessageTokens(
  text: string,
  embeddedContexts: ReadonlyArray<ParsedTerminalContextEntry>,
): { text: string; tokens: UserMessageToken[] } {
  const tokens: UserMessageToken[] = [];
  let masked = "";
  const push = (token: UserMessageToken) => {
    masked += encodeToken(tokens.length);
    tokens.push(token);
  };
  const maskMentions = (slice: string) => {
    for (const segment of splitPromptIntoComposerSegments(slice, [], {
      allowTrailingAgentAndSkillMentions: true,
      allowTrailingPathMentions: true,
    })) {
      if (segment.type === "text") {
        masked += segment.text;
      } else if (segment.type === "mention") {
        const line = masked.slice(masked.lastIndexOf("\n") + 1);
        const end = mentionEnd(segment.rawValue, line);
        const rawValue = segment.rawValue.slice(0, end);
        const [trimmed] =
          end === segment.rawValue.length
            ? [segment]
            : splitPromptIntoComposerSegments(`@${rawValue}`, [], {
                allowTrailingAgentAndSkillMentions: true,
                allowTrailingPathMentions: true,
              });
        if (trimmed?.type === "mention") {
          push({ kind: "mention", raw: `@${rawValue}`, segment: trimmed });
        } else {
          masked += `@${rawValue}`;
        }
        masked += segment.rawValue.slice(end);
      }
    }
  };

  let cursor = 0;
  for (const context of embeddedContexts) {
    const label = formatInlineTerminalContextLabel(context.header);
    const index = text.indexOf(label, cursor);
    if (index === -1) continue;
    maskMentions(text.slice(cursor, index));
    push({ kind: "terminal", raw: label, context });
    cursor = index + label.length;
  }
  maskMentions(text.slice(cursor));
  return { text: masked, tokens };
}
