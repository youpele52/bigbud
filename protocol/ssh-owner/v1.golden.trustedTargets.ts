import type { Message } from "./v1.golden.codec.ts";

/**
 * Owner-private verified-target record (Request 210, Reply 116;
 * v1.trusted_targets.proto). The list verb has no operands.
 */
export function trustedTargetsWireCases(
  request: (tag: number, operation: Message) => Message,
  reply: (tag: number, outcome: Message) => Message,
): Record<string, Message> {
  return {
    list_trusted_targets: request(210, []),
    trusted_targets: reply(116, [
      [1, "ssh:devbox"],
      [1, "ssh:host=192.0.2.7&user=dev"],
    ]),
    trusted_targets_empty: reply(116, []),
  };
}
