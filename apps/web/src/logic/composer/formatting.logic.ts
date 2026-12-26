import type { MarkdownFormatAction } from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";

import { formatMarkdownText } from "../markdown/formatting.logic";
import type { MarkdownTextChange } from "../markdown/textEdits.logic";
import { splitPromptIntoComposerSegments } from "./editor-mentions.logic";

function mentionValues(text: string): string {
  return splitPromptIntoComposerSegments(text, [], {
    allowTrailingAgentAndSkillMentions: true,
    allowTrailingPathMentions: true,
  })
    .flatMap((segment) => (segment.type === "mention" ? [segment.rawValue] : []))
    .join("\n");
}

/** Formats composer text. Null when a marker would become part of a mention and break it. */
export function formatComposerText(
  text: string,
  start: number,
  end: number,
  action: MarkdownFormatAction,
): MarkdownTextChange | null {
  const change = formatMarkdownText(text, start, end, action);
  return change && mentionValues(change.text) === mentionValues(text) ? change : null;
}
