import { VOICE_PREVIEW_SENTENCE } from "@bigbud/shared/voiceReadback";
import type { ReadbackCommand, ReadbackPreferences } from "@bigbud/contracts/voice";

export function isReadbackCommand(cmd: { type: string }): cmd is ReadbackCommand {
  return (
    typeof cmd.type === "string" && (cmd.type === "readback" || cmd.type.startsWith("readback-"))
  );
}

export type ReadbackUpdate = Extract<ReadbackCommand, { type: "readback" }>;

export function readbackTurnKey(input: {
  threadId: string;
  sessionEpoch: number;
  turnId: string;
  backendId?: string;
}) {
  return JSON.stringify([input.backendId, input.threadId, input.sessionEpoch, input.turnId]);
}

export function checkReadbackIdentity(input: {
  job: string;
  backendId?: string;
  threadId: string;
  turnId: string;
  sessionEpoch: number;
}) {
  if (
    typeof input.backendId !== "string" ||
    !input.backendId ||
    input.backendId.length > 1024 ||
    !Number.isSafeInteger(input.sessionEpoch) ||
    input.sessionEpoch < 0 ||
    ![input.job, input.threadId, input.turnId].every(
      (value) => typeof value === "string" && value.length > 0 && value.length <= 256,
    )
  )
    throw new Error("Invalid readback request.");
}

export function checkReadbackUpdate(input: ReadbackUpdate) {
  checkReadbackIdentity(input);
  if (
    !Number.isSafeInteger(input.revision) ||
    input.revision < 1 ||
    typeof input.final !== "boolean" ||
    typeof input.text !== "string" ||
    Buffer.byteLength(input.text) > 65536 ||
    (input.mode !== undefined && input.mode !== "full" && input.mode !== "summary") ||
    (input.replay !== undefined && typeof input.replay !== "boolean") ||
    (input.summaryOverflow !== undefined &&
      (input.summaryOverflow !== true ||
        input.mode !== "summary" ||
        input.replay ||
        !input.final ||
        input.text !== "" ||
        input.sourceOffset)) ||
    typeof input.messageId !== "string" ||
    !input.messageId ||
    input.messageId.length > 256 ||
    input.sequence === undefined ||
    !Number.isSafeInteger(input.sequence) ||
    input.sequence < 0 ||
    (input.sourceOffset !== undefined &&
      (!Number.isSafeInteger(input.sourceOffset) || input.sourceOffset < 0))
  )
    throw new Error("Invalid readback request.");
}

export function previewInput(id: string): ReadbackUpdate {
  return {
    type: "readback",
    backendId: "local",
    messageId: id,
    sequence: 0,
    job: id,
    threadId: id,
    turnId: id,
    sessionEpoch: 0,
    revision: 1,
    final: true,
    text: VOICE_PREVIEW_SENTENCE,
  };
}

// Mode applies to the next turn; rate is sampled at each phrase boundary.
export function playbackSettingsChanged(previous: ReadbackPreferences, next: ReadbackPreferences) {
  return (Object.keys(next) as (keyof ReadbackPreferences)[]).some(
    (key) => key !== "mode" && key !== "rate" && next[key] !== previous[key],
  );
}

const words = new Intl.Segmenter(undefined, { granularity: "word" });

// Only a complete, bounded source can bypass generation. Count word-like
// segments rather than whitespace so unspaced languages use the same limit.
export function isShortReply(input: ReadbackUpdate) {
  if (!input.final || input.sourceOffset || !input.text.trim()) return false;
  let count = 0;
  for (const segment of words.segment(input.text)) {
    if (segment.isWordLike && ++count > 50) return false;
  }
  return true;
}
