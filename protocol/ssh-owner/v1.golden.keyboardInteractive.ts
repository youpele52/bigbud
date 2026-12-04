import type { Message } from "./v1.golden.codec.ts";

/**
 * U26 keyboard-interactive login (Request 204–206, Reply 113, ErrorCode 86–87;
 * v1.keyboard_interactive.proto). No frame carries an answer: each prompt names the private
 * answer socket the owner made for it.
 */
export function keyboardInteractiveWireCases(
  request: (tag: number, body: Message) => Message,
  reply: (tag: number, body: Message) => Message,
) {
  const lease = new Uint8Array(32).fill(0xd2);
  const error = (code: number) => reply(10, [[1, code]]);
  return {
    keyboard_interactive_begin: request(204, [[1, lease]]),
    keyboard_interactive_answer: request(205, [
      [1, lease],
      [2, 2],
    ]),
    keyboard_interactive_cancel: request(206, [[1, lease]]),
    keyboard_interactive_prompt: reply(113, [
      [1, lease],
      [2, 2],
      [5, "(u@h) Verification code: "],
      [7, 3],
      [8, "/tmp/bigbud-oc1-0123456789abcdef/s"],
      [9, 120_000],
    ]),
    error_keyboard_interactive_prompt_expired: error(86),
    error_keyboard_interactive_prompt_limit: error(87),
  };
}
