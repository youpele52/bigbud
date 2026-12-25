/**
 * No text generation model exists yet: none is set and no model has completed a chat turn.
 * Its fixed reason is safe to send to the desktop.
 */
export class NoTextGenerationModelError extends Error {
  readonly reason = "no-model";
  constructor() {
    super("No text generation model");
  }
}

export const voiceFailureReason = (error: unknown) =>
  error instanceof NoTextGenerationModelError ? error.reason : undefined;

/** Plain speakable text only: no Markdown, HTML or control characters, at most 600 scalars. */
export function isPlainSummary(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim() || Array.from(value).length > 600) return false;
  if (
    /[\p{Cs}\u007f-\u009f]/u.test(value) ||
    /```|`|\*\*|__|<\/?[a-z][^>]*>|\]\(|^\s*(?:#{1,6}|>|[-+*])\s/imu.test(value)
  )
    return false;
  return !Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 && ![9, 10, 13].includes(code);
  });
}
