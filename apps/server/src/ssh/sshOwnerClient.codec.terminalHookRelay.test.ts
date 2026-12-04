import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { writeSshOwnerTerminalOperation } from "./sshOwnerClient.codec.terminal.ts";
import {
  isTerminalHookEnvFile,
  readTerminalHookRelay,
  writeTerminalHookRelay,
  type TerminalHookRelayOperation,
} from "./sshOwnerClient.codec.terminalHookRelay.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

const frames = new Map(
  readFileSync(new URL("../../../../protocol/ssh-owner/v1.golden.frames", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.includes("=") && !line.startsWith("#"))
    .map((line) => line.split("=") as [string, string]),
);
const lease = new Uint8Array(32).fill(94);
const ENV_FILE = "/home/tester/.bigbud/agent/run/hooks/p-1.env";

function encode(operation: TerminalHookRelayOperation): string {
  const writer = new WireWriter();
  writeTerminalHookRelay(writer, operation);
  return Buffer.from(writer.finish()).toString("hex");
}

function encodePrepare(hookEnvFile: string): string {
  const writer = new WireWriter();
  writeSshOwnerTerminalOperation(writer, new WireWriter(), {
    kind: "prepareSshOwnerTerminal",
    cwd: "/home/tester/work",
    threadId: "thread",
    terminalId: "terminal",
    cols: 80,
    rows: 24,
    hookEnvFile,
  });
  return Buffer.from(writer.finish()).toString("hex");
}

/** Reply body = tag 121 (0xca 0x07), length, then the state message. */
const state = (name: string) => {
  const hex = frames.get(name)!;
  return Buffer.from(hex.slice(hex.indexOf("ca07") + 6), "hex");
};

describe("Direct SSH terminal hook relay codec", () => {
  it("encodes exactly the golden request operations", () => {
    for (const [kind, name] of [
      ["terminalHookRelayOpen", "terminal_hook_relay_open"],
      ["terminalHookRelayStatus", "terminal_hook_relay_status"],
      ["terminalHookRelayClose", "terminal_hook_relay_close"],
    ] as const) {
      expect(frames.get(name)?.endsWith(encode({ kind, lease })), name).toBe(true);
    }
    expect(frames.get("terminal_prepare_hook_env_file")?.endsWith(encodePrepare(ENV_FILE))).toBe(
      true,
    );
  });

  it("decodes the golden listening and exited replies", () => {
    const listening = readTerminalHookRelay(state("terminal_hook_relay_listening"));
    expect(Array.from(listening.lease)).toEqual(Array.from(lease));
    expect(listening).toMatchObject({
      phase: "listening",
      socketPath: "/tmp/bigbud-oc1-0123456789abcdef/s",
    });
    expect(readTerminalHookRelay(state("terminal_hook_relay_exited"))).toMatchObject({
      phase: "exited",
      exitCode: 0,
    });
  });

  it("refuses a short lease and an env file the owner would refuse", () => {
    expect(() => encode({ kind: "terminalHookRelayOpen", lease: new Uint8Array(31) })).toThrow(
      SshOwnerClientOwnerError,
    );
    for (const path of ["env", "/tmp/../x", "/tmp/a b", "/tmp/a'b", "/tmp/$x", "/tmp/a\nb"]) {
      expect(isTerminalHookEnvFile(path), path).toBe(false);
      expect(() => encodePrepare(path), path).toThrow(SshOwnerClientOwnerError);
    }
    expect(isTerminalHookEnvFile(ENV_FILE)).toBe(true);
  });
});
