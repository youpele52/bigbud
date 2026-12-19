import { readbackTurnKey, type ReadbackUpdate } from "./readback.input";
import type { Job } from "./readback.job";

// Rust scans the supplied prefix for an open Markdown fence. Retain its exact
// marker across window eviction so hidden code never turns into ordinary prose.
function fenceContext(consumed: string) {
  let marker = "";
  for (const line of consumed.split("\n")) {
    const match = /^(~{3,}|`{3,})/.exec(line.trimStart());
    if (!match) continue;
    if (!marker) marker = match[0];
    else if (match[0].startsWith(marker) && line.trim() === match[0]) marker = "";
  }
  return marker ? `${marker}\n` : "";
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
    const context = fenceContext(bytes.toString("utf8", 0, job.offset));
    text = context + bytes.toString("utf8", job.offset);
    if (Buffer.byteLength(text) + Buffer.byteLength(input.text) > 65536) return false;
    const retained = Buffer.byteLength(context);
    job.base += job.offset - retained;
    job.offset = retained;
  }
  job.input = { ...input, text: text + input.text };
  return true;
}
