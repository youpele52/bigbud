import { bytes, type Message } from "./v1.golden.codec.ts";

type Frame = (tag: number, body: Message) => Message;

const id = bytes("0123456789abcdef0123456789abcdef");

/**
 * E4c patch saves over Direct SSH: Request 220 `workspace_patch` (begin with one edit, a part,
 * a commit) and Reply 120 `workspace_patch_state` (committed, a conflict with the host's current
 * SHA-256, and too many live saves), and the HelloAccepted capability that announces them.
 */
export function workspacePatchWireCases(request: Frame, reply: Frame): Record<string, Message> {
  return {
    workspace_patch_begin: request(220, [
      [1, "/srv/work"],
      [2, "notes.txt"],
      [3, 1],
      [5, bytes("ab".repeat(32))],
      [6, 12],
      [7, bytes("cd".repeat(32))],
      [8, 18],
      [
        9,
        [
          [1, 6],
          [3, 6],
        ],
      ],
    ]),
    workspace_patch_part: request(220, [
      [1, "/srv/work"],
      [2, "notes.txt"],
      [3, 2],
      [4, id],
      [10, 1_048_576],
      [11, Buffer.from("there ")],
    ]),
    workspace_patch_commit: request(220, [
      [1, "/srv/work"],
      [2, "notes.txt"],
      [3, 4],
      [4, id],
    ]),
    workspace_patch_state_committed: reply(120, [
      [1, id],
      [2, 4],
      [3, 6],
      [4, 18],
      [7, bytes("cd".repeat(32))],
    ]),
    workspace_patch_state_conflict: reply(120, [
      [1, id],
      [2, 5],
      [5, 1],
      [6, bytes("ef".repeat(32))],
    ]),
    // E4c second review: `begin` refused because every upload slot of the target holds a live
    // save (WorkspacePatchRefusal 16 `TOO_MANY_SAVES`), reported as aborted with nothing held.
    workspace_patch_state_too_many_saves: reply(120, [
      [1, id],
      [2, 5],
      [5, 16],
    ]),
    // Review finding 16: the owner announces patch saves (HelloAccepted field 14).
    hello_accepted_capabilities: [
      [
        2,
        [
          [1, 1],
          [3, bytes("002a")],
          [6, bytes("0061ff")],
          [7, true],
          [14, "workspace.patch"],
        ],
      ],
    ],
  };
}
