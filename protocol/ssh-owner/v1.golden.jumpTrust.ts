import { bytes, type Message } from "./v1.golden.codec.ts";

/**
 * U27 per-hop trust: optional `jump_leg` on inspect (field 10) and approve
 * (field 11), the route's leg count and the inspected leg's label on the
 * `Trust` reply, and a route failure naming its leg.
 */
export function jumpTrustWireCases(
  request: (tag: number, operation: Message) => Message,
  reply: (tag: number, outcome: Message) => Message,
): Record<string, Message> {
  return {
    inspect_trust_jump_leg: request(10, [[1, 2]]),
    approve_trust_jump_leg: request(11, [
      [1, bytes("00feff")],
      [2, 2],
    ]),
    trust_route_required: reply(11, [
      [1, 2],
      [2, bytes("00feff")],
      [3, "ssh-ed25519"],
      [4, "SHA256:fixture"],
      [5, 2],
      [6, 3],
      [7, "[inner.example.test]:2222"],
    ]),
    trust_route_host_key_changed: reply(10, [
      [1, 7],
      [
        2,
        [
          [1, 2],
          [2, 3],
        ],
      ],
    ]),
  };
}
