import { expect, it } from "vitest";
import { decodeFramePayload, encodeFramePayload } from "./remoteAgentProtocol.codec.ts";

it("round-trips agent status and a hook-enabled PTY create", () => {
  const status = {
    type: "terminalAgentStatus" as const,
    value: {
      ptyId: "pty-1",
      launch: 7,
      revision: 3,
      state: "finished",
      completedTurn: 2,
      provider: "claude",
    },
  };
  expect(decodeFramePayload(encodeFramePayload(status))).toEqual(status);

  const question = {
    ...status,
    value: { ...status.value, state: "needs-input", provider: "ohMyPi", completedTurn: 0 },
  };
  expect(decodeFramePayload(encodeFramePayload(question))).toEqual(question);

  const create = {
    type: "ptyCreateRequest" as const,
    value: {
      requestId: "r",
      ptyId: "pty-1",
      requestDigest: new Uint8Array([1]),
      workspaceHandle: "w",
      cwd: "/",
      shell: "/bin/zsh",
      args: [],
      cols: 80,
      rows: 24,
      agentHooks: {
        files: [{ relativePath: "zsh/.zshenv", content: new Uint8Array([35]), executable: false }],
      },
    },
  };
  const decoded = decodeFramePayload(encodeFramePayload(create));
  expect(decoded.type).toBe("ptyCreateRequest");
  if (decoded.type !== "ptyCreateRequest") return;
  expect(decoded.value.agentHooks).toEqual(create.value.agentHooks);
});

it("round-trips prompt-marker scripts as create field 31", () => {
  const file = { relativePath: "zsh/.zshenv", content: new Uint8Array([35]), executable: false };
  const create = {
    type: "ptyCreateRequest" as const,
    value: {
      requestId: "r",
      ptyId: "pty-1",
      requestDigest: new Uint8Array([1]),
      workspaceHandle: "w",
      cwd: "/",
      shell: "/bin/zsh",
      args: [],
      cols: 80,
      rows: 24,
      shellIntegration: { files: [file] },
    },
  };
  const bytes = encodeFramePayload(create);
  // Field 31, length-delimited: varint tag (31 << 3) | 2 = 0xFA 0x01.
  const hasTag = bytes.some((byte, index) => byte === 0xfa && bytes[index + 1] === 0x01);
  expect(hasTag).toBe(true);
  const decoded = decodeFramePayload(bytes);
  if (decoded.type !== "ptyCreateRequest") throw new Error("expected a create request");
  expect(decoded.value.shellIntegration).toEqual({ files: [file] });
  expect(decoded.value.agentHooks).toBeUndefined();
});
