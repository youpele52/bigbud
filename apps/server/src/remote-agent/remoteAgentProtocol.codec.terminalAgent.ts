import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import type { RemoteAgentTerminalAgentFrame } from "./remoteAgentProtocol.terminalAgent.ts";
import {
  decodeTableFrame,
  encodeTableFrame,
  type TableFrames,
  type TableSchema,
} from "./remoteAgentProtocol.codec.table.ts";

/** `TerminalAgentHooks` inside `PtyCreateRequest` field 30. */
export const TERMINAL_AGENT_HOOKS_SCHEMA: TableSchema = [
  [
    1,
    "files",
    {
      repeated: [
        [1, "relativePath", "string"],
        [2, "content", "bytes"],
        [3, "executable", "bool"],
      ],
    },
  ],
];

const frames: TableFrames<RemoteAgentTerminalAgentFrame["type"]> = [
  [
    180,
    "terminalAgentStatus",
    [
      [1, "ptyId", "string"],
      [2, "launch", "uint"],
      [3, "revision", "uint"],
      [4, "state", "string"],
      [5, "completedTurn", "uint"],
      [6, "provider", "string"],
    ],
  ],
];

export function encodeTerminalAgentFrame(
  frame: RemoteAgentFrame,
): { readonly field: number; readonly value: Uint8Array } | undefined {
  if (frame.type !== "terminalAgentStatus") return undefined;
  return encodeTableFrame(frames, frame);
}

export function decodeTerminalAgentFrame(
  field: number,
  bytes: Uint8Array,
): RemoteAgentTerminalAgentFrame | undefined {
  return decodeTableFrame(frames, field, bytes) as RemoteAgentTerminalAgentFrame | undefined;
}
