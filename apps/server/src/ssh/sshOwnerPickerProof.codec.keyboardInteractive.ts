import { decodeMessage, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { isExactRemotePath } from "./sshOwnerPickerProof.codec.gitUpload.ts";
import {
  boolValue,
  bytesValue,
  invalid,
  PickerProofOwnerError,
  PROOF_TOKEN_BYTES,
  stringValue,
  uintValue,
} from "./sshOwnerPickerProof.codec.wire.ts";

/**
 * U26 keyboard-interactive login through the owner (v1.keyboard_interactive.proto; Request
 * 204–206, Reply 113). No answer is part of an operation: the caller writes it to the private
 * socket each prompt names, then sends `keyboardInteractiveAnswer` for that round. A login that
 * finishes answers the credential state (Reply 106) instead of a prompt.
 *
 * @module sshOwnerPickerProof.codec.keyboardInteractive
 */
export type KeyboardInteractiveOperation =
  | {
      readonly kind: "keyboardInteractiveBegin" | "keyboardInteractiveCancel";
      readonly lease: Uint8Array;
    }
  | {
      readonly kind: "keyboardInteractiveAnswer";
      readonly lease: Uint8Array;
      readonly round: number;
    };

export interface KeyboardInteractivePrompt {
  readonly lease: Uint8Array;
  /** One-based prompt number within this login (at most eight). */
  readonly round: number;
  readonly name: string;
  readonly instruction: string;
  readonly prompt: string;
  /** False (masked) unless the owner observed the server's echo flag. */
  readonly echo: boolean;
  readonly attemptsRemaining: number;
  readonly socketPath: string;
  readonly answerDeadlineMs: number;
}

export const MAX_KEYBOARD_INTERACTIVE_PROMPTS = 8;
const MAX_ATTEMPTS = 3;
const MAX_PROMPT_BYTES = 3 * 1024;
const MAX_DEADLINE_MS = 600_000;
const TAG = {
  keyboardInteractiveBegin: 204,
  keyboardInteractiveAnswer: 205,
  keyboardInteractiveCancel: 206,
} as const;

const KINDS: ReadonlySet<string> = new Set(Object.keys(TAG));

export function isKeyboardInteractiveOperation(operation: {
  readonly kind: string;
}): operation is KeyboardInteractiveOperation {
  return KINDS.has(operation.kind);
}

const lease = (bytes: Uint8Array) => {
  if (bytes.length !== PROOF_TOKEN_BYTES) throw new PickerProofOwnerError("invalidOperands");
  return bytes;
};

export function writeKeyboardInteractive(
  writer: WireWriter,
  operation: KeyboardInteractiveOperation,
): void {
  const operands = new WireWriter();
  operands.fieldBytes(1, lease(operation.lease));
  if (operation.kind === "keyboardInteractiveAnswer") {
    if (
      !Number.isInteger(operation.round) ||
      operation.round < 1 ||
      operation.round > MAX_KEYBOARD_INTERACTIVE_PROMPTS
    )
      throw new PickerProofOwnerError("invalidOperands");
    operands.fieldUint(2, operation.round);
  }
  writer.fieldRepeatedMessage(TAG[operation.kind], operands.finish());
}

const hasControl = (text: string) => [...text].some((char) => /\p{Cc}/u.test(char));

/** Reply 113. */
export function readKeyboardInteractivePrompt(bytes: Uint8Array): KeyboardInteractivePrompt {
  const seen = new Set<number>();
  let token: Uint8Array | undefined;
  let round = 0;
  let name = "";
  let instruction = "";
  let prompt = "";
  let echo = false;
  let attempts = 0;
  let socketPath = "";
  let deadline = 0;
  decodeMessage(bytes, (field, wire, reader) => {
    if (seen.has(field)) return invalid();
    seen.add(field);
    if (field === 1) token = bytesValue(wire, reader);
    else if (field === 2) round = uintValue(wire, reader);
    else if (field === 3) name = stringValue(wire, reader);
    else if (field === 4) instruction = stringValue(wire, reader);
    else if (field === 5) prompt = stringValue(wire, reader);
    else if (field === 6) echo = boolValue(wire, reader);
    else if (field === 7) attempts = uintValue(wire, reader);
    else if (field === 8) socketPath = stringValue(wire, reader);
    else if (field === 9) deadline = uintValue(wire, reader);
    else return invalid();
  });
  const texts = [name, instruction, prompt];
  if (
    token?.length !== PROOF_TOKEN_BYTES ||
    round < 1 ||
    round > MAX_KEYBOARD_INTERACTIVE_PROMPTS ||
    prompt.trim() === "" ||
    texts.some((text) => text.length > MAX_PROMPT_BYTES || hasControl(text)) ||
    attempts < 1 ||
    attempts > MAX_ATTEMPTS ||
    !isExactRemotePath(socketPath) ||
    deadline < 1 ||
    deadline > MAX_DEADLINE_MS
  )
    return invalid();
  return {
    lease: token,
    round,
    name,
    instruction,
    prompt,
    echo,
    attemptsRemaining: attempts,
    socketPath,
    answerDeadlineMs: deadline,
  };
}
