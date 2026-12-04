import { decodeMessage } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { boolValue, bytesValue, invalid, uintValue } from "./sshOwnerClient.codec.wire.ts";

const MAX_COMMAND_BYTES = 64 * 1024;
const MAX_IDENTITY_BYTES = 256;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_TIMEOUT_MS = 120_000;

export interface SshOwnerShellResult {
  readonly output: string;
  readonly exitCode: number;
  readonly truncated: boolean;
  readonly timedOut: boolean;
}

export interface SshOwnerAcpCommandResult {
  readonly output: string;
  readonly exitCode: number;
  readonly truncated: boolean;
}

export const SHELL_PROVIDERS = [
  "claude",
  "codex",
  "copilot",
  "cursor",
  "devin",
  "opencode",
  "pi",
  "thread-tool",
] as const;

export function validIdentity(value: string): boolean {
  return value.length > 0 && value.length <= MAX_IDENTITY_BYTES && !value.includes("\0");
}

export function validCommand(value: string): boolean {
  return value.length > 0 && !value.includes("\0") && Buffer.byteLength(value) <= MAX_COMMAND_BYTES;
}

export function validTimeout(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= MAX_TIMEOUT_MS;
}

const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });

function readOutput(bytes: Uint8Array): string {
  if (bytes.length > MAX_OUTPUT_BYTES) return invalid();
  return decoder.decode(bytes);
}

export function readSshOwnerShellResult(bytes: Uint8Array): SshOwnerShellResult {
  let output = "";
  let exitCode: number | undefined;
  let truncated: boolean | undefined;
  let timedOut: boolean | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) output = readOutput(bytesValue(wire, reader));
    else if (field === 2) exitCode = uintValue(wire, reader);
    else if (field === 3) truncated = boolValue(wire, reader);
    else if (field === 4) timedOut = boolValue(wire, reader);
    else reader.skip(wire);
  });
  if (exitCode !== undefined && exitCode > 255) return invalid();
  return {
    output,
    exitCode: exitCode ?? 0,
    truncated: truncated ?? false,
    timedOut: timedOut ?? false,
  };
}

export function readSshOwnerAcpCommandResult(bytes: Uint8Array): SshOwnerAcpCommandResult {
  let output = "";
  let exitCode: number | undefined;
  let truncated: boolean | undefined;
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) output = readOutput(bytesValue(wire, reader));
    else if (field === 2) exitCode = uintValue(wire, reader);
    else if (field === 3) truncated = boolValue(wire, reader);
    else reader.skip(wire);
  });
  if (exitCode !== undefined && exitCode > 255) return invalid();
  return { output, exitCode: exitCode ?? 0, truncated: truncated ?? false };
}
