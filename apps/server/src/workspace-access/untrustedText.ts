/**
 * Untrusted, user-derived text (names, titles, host labels, paths) placed in agent-facing
 * messages. Bidi controls are stripped so the text cannot visually reorder what surrounds it.
 *
 * @module untrustedText
 */

const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/gu;
const CONTROL_CHARACTERS = /\p{Cc}/gu;

export function stripBidiControls(text: string): string {
  return text.replace(BIDI_CONTROLS, "");
}

/** `text` without bidi or control characters, for values that are JSON-encoded afterwards. */
export function stripUntrustedControls(text: string): string {
  return stripBidiControls(text).replace(CONTROL_CHARACTERS, "");
}

/**
 * JSON for `value` with `<` and `>` escaped as `\u003c`/`\u003e`, so untrusted text can never
 * open or close a surrounding tag such as `</attached_projects>`. Still valid JSON.
 */
export function encodeUntrustedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</gu, "\\u003c").replace(/>/gu, "\\u003e");
}

/** A JSON string literal of `text` without bidi or control characters or raw angle brackets. */
export function encodeUntrustedText(text: string): string {
  return encodeUntrustedJson(stripUntrustedControls(text));
}
