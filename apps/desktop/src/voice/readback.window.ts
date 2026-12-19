import { readbackTurnKey, type ReadbackUpdate } from "./readback.input";
import type { Job } from "./readback.job";

// Rust scans the supplied prefix for an open Markdown fence. Retain its exact
// marker across window eviction so hidden code never turns into ordinary prose.
function markdownContext(consumed: string) {
  let marker = "";
  // Match Rust's fence_marker: the opening line must be complete, and a
  // backtick in its suffix makes this an inline span, not an opening fence.
  for (const line of consumed.split("\n").slice(0, -1)) {
    const trimmed = line.trimStart();
    const match = /^(~{3,}|`{3,})/.exec(trimmed);
    if (!match || (match[0].startsWith("`") && trimmed.slice(match[0].length).includes("`")))
      continue;
    if (!marker) marker = match[0];
    else if (match[0].startsWith(marker) && line.trim() === match[0]) marker = "";
  }
  if (marker) return `${marker}\n`;
  // The Rust scanner can return a phrase boundary inside a long link label.
  // Retain its opener, not the entire spoken label. A large label must still
  // leave space for the next page. Keep inline delimiters inside the label.
  const line = consumed.slice(consumed.lastIndexOf("\n") + 1);
  const open = line.indexOf("[", line.lastIndexOf("]") + 1);
  if (open < 0) return "";
  const label = line.slice(open);
  return label.includes("`") ? label : "[";
}

export function applyRevision(job: Job, input: ReadbackUpdate): boolean {
  const previous = job.input;
  if (
    readbackTurnKey(input) !== job.turnKey ||
    input.replay !== previous.replay ||
    (input.replay && input.messageId !== previous.messageId) ||
    (previous.sequence !== undefined && (input.sequence ?? -1) < previous.sequence)
  )
    return false;

  const start = input.sourceOffset ?? 0;
  if (!start) {
    if (job.base || previous.sourceOffset) return false;
    if (!input.text.startsWith(previous.text)) {
      const prefix = Buffer.from(previous.text).subarray(0, job.offset);
      if (job.boundary || !Buffer.from(input.text).subarray(0, job.offset).equals(prefix))
        return false;
    }
    job.input = input;
    return true;
  }

  // Nonzero offsets are append-only byte pages. Never treat a missing page as
  // replacement text, or make an in-flight reply relative to the new window.
  const bytes = Buffer.from(previous.text);
  if (start !== job.base + bytes.length || input.revision !== previous.revision + 1) return false;
  let text = previous.text;
  if (bytes.length + Buffer.byteLength(input.text) > 65536) {
    const context = markdownContext(bytes.toString("utf8", 0, job.offset));
    text = context + bytes.toString("utf8", job.offset);
    if (Buffer.byteLength(text) + Buffer.byteLength(input.text) > 65536) return false;
    const retained = Buffer.byteLength(context);
    job.base += job.offset - retained;
    job.offset = retained;
  }
  job.input = { ...input, text: text + input.text };
  return true;
}
