import { bytes, type Message } from "./v1.golden.codec.ts";

type Frame = (tag: number, body: Message) => Message;

// E4b: the version every full-read part and digest carries.
const version: Message = [
  [1, 1_048_578],
  [2, 1_764_288_000],
  [3, 1_764_288_001],
  [4, 4242],
];

/**
 * Directory listing and preview replies, including the E4a fields with set values, the E4b
 * full-read steps (a 1 MiB part and a host-side digest segment), and the E4d stat step and
 * byte-path preview.
 */
export function workspaceReadWireCases(request: Frame, reply: Frame): Record<string, Message> {
  return {
    preview_stream_open: request(18, [
      [1, "/fixture/root"],
      [2, "data.bin"],
      [9, bytes("7a".repeat(32))],
    ]),
    preview_stream_close: request(18, [
      [1, "/fixture/root"],
      [2, "data.bin"],
      [10, bytes("7a".repeat(32))],
    ]),
    preview_stream_listening: reply(15, [[8, "/tmp/bigbud-oc1-0123456789abcdef/s"]]),
    proof_workspace_chunk: request(18, [
      [1, "/fixture/root"],
      [2, "data.bin"],
      [5, [[1, 1_048_576]]],
    ]),
    // The second 32 MiB digest segment.
    proof_workspace_digest: request(18, [
      [1, "/fixture/root"],
      [2, "data.bin"],
      [
        6,
        [
          [1, 33_554_432],
          [2, 33_554_432],
        ],
      ],
    ]),
    // Part 0 of two: any bytes, the host's write verdict and the version.
    proof_workspace_result_chunk: reply(15, [
      [1, bytes("00ff")],
      [2, 1_048_578],
      [3, true],
      [5, false],
      [6, true],
      [7, version],
    ]),
    // A digest segment: the host's SHA-256 of it and the version after hashing, no data.
    proof_workspace_result_digest: reply(15, [
      [2, 1_048_578],
      [4, bytes("ab".repeat(32))],
      [7, version],
    ]),
    proof_directory_result: reply(16, [
      [
        1,
        [
          [1, "hidden"],
          [2, true],
        ],
      ],
      [1, [[1, "name\twith-tab"]]],
      [2, true],
    ]),
    // An escaped non-UTF-8 name: its flag is set, so it is listed read only.
    proof_directory_result_undecodable: reply(16, [
      [
        1,
        [
          [1, "caf\\xE9.txt"],
          [3, true],
        ],
      ],
    ]),
    // E4d: the "changed on disk" hint's stat step (version only).
    proof_workspace_stat: request(18, [
      [1, "/fixture/root"],
      [2, "data.bin"],
      [7, []],
    ]),
    proof_workspace_result_stat: reply(15, [
      [2, 1_048_578],
      [7, version],
    ]),
    // E4d: a preview by the raw bytes of a name that isn't UTF-8 ("caf\xE9.txt"); the text
    // path is empty.
    proof_workspace_preview_name_bytes: request(18, [
      [1, "/fixture/root"],
      [3, []],
      [8, bytes("636166e92e747874")],
    ]),
    // A preview with the host's write verdict: an explicitly present `false` is meaningful.
    proof_workspace_result_host_access: reply(15, [
      [1, bytes("6869")],
      [2, 2],
      [5, false],
      [6, true],
    ]),
  };
}
