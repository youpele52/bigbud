import type { Message } from "./v1.golden.codec.ts";

/**
 * W7 remote system stats: Request 180 `sample_system_status` (no operands) and
 * Reply 101 `system_status_sample` (the owner's typed parse of its recipe; the
 * former raw `sections` field 1 is reserved). No command, argv, path or
 * environment is ever sent.
 */
export function systemStatusWireCases(
  request: (tag: number, operation: Message) => Message,
  reply: (tag: number, outcome: Message) => Message,
): Record<string, Message> {
  return {
    sample_system_status: request(180, []),
    system_status_sample: reply(101, [
      [2, "Linux"],
      [3, "vps-1"],
      [4, "x86_64"],
      [5, "6.1.0"],
      [
        6,
        [
          [1, 1000],
          [2, 800],
        ],
      ],
      [
        7,
        [
          [1, "cpu0"],
          [
            2,
            [
              [1, 500],
              [2, 400],
            ],
          ],
        ],
      ],
      [8, 4_194_304],
      [9, 1_048_576],
      [10, 2_097_152],
      [11, 1_572_864],
      [12, 123_450],
      [
        13,
        [
          [1, "/dev/vda1"],
          [2, "/"],
          [3, 10_240_000],
          [4, 2_048_000],
          [5, 8_192_000],
        ],
      ],
      [14, true],
      [
        15,
        [
          [1, "eth0"],
          [2, 1024],
          [3, 2048],
        ],
      ],
      [
        17,
        [
          [1, 1],
          [3, "init"],
          [4, 1_048_576],
          [5, 2_097_152],
          [6, "S"],
          [7, 1200],
          [8, 50],
        ],
      ],
      [
        19,
        [
          [1, "/sys/class/thermal/thermal_zone0/temp"],
          [2, 42_000],
        ],
      ],
    ]),
  };
}
