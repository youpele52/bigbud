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
