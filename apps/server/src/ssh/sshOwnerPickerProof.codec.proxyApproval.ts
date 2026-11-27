import { decodeMessage, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import {
  bytesValue,
  EMPTY,
  invalid,
  PROOF_TOKEN_BYTES,
  stringValue,
  uintValue,
} from "./sshOwnerPickerProof.codec.wire.ts";

/**
 * U27 step 4 / U32 approved proxy commands (v1.proxy_approval.proto; Request 200–203,
 * Reply 111–112). Owner-wide: an alias that needs an approval does not bind as a target, so
 * inspection and revocation name the bare alias. The refused directive's name (U32) travels
 * in the inspection, never on `Error`.
 *
 * @module sshOwnerPickerProof.codec.proxyApproval
 */
export type ProxyApprovalOperation =
  | { readonly kind: "inspectProxyCommand"; readonly targetId: string }
  | { readonly kind: "approveProxyCommand"; readonly challenge: Uint8Array }
  | { readonly kind: "revokeProxyCommand"; readonly targetId: string }
  | { readonly kind: "listProxyApprovals" };

export type ProxyCommandKind = "proxyCommand" | "matchExec";
export type ProxyApprovalState = "clear" | "required" | "changed" | "directiveRefused";

export interface ProxyCommandApproval {
  readonly targetId: string;
  readonly state: ProxyApprovalState;
  readonly kind?: ProxyCommandKind;
  readonly commandText: string;
  readonly executablePath: string;
  /** Lowercase hex SHA-256 of the executable, or empty. */
  readonly executableSha256: string;
  readonly challenge: Uint8Array;
  readonly expiresInMs: number;
  readonly refusedDirective: string;
}

export interface ProxyApprovalRecord {
  readonly targetId: string;
  readonly kind: ProxyCommandKind;
  readonly commandText: string;
  readonly executablePath: string;
  readonly executableSha256: string;
}

const PROXY_KINDS = new Set(["inspectProxyCommand", "approveProxyCommand", "revokeProxyCommand"]);

export const isProxyApprovalOperation = (operation: {
  readonly kind: string;
}): operation is ProxyApprovalOperation =>
  PROXY_KINDS.has(operation.kind) || operation.kind === "listProxyApprovals";

const ALIAS = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,254}$/u;

export function writeProxyApproval(writer: WireWriter, operation: ProxyApprovalOperation): void {
  const body = new WireWriter();
  switch (operation.kind) {
    case "inspectProxyCommand":
    case "revokeProxyCommand":
      if (!ALIAS.test(operation.targetId)) throw new RangeError("invalid SSH alias");
      body.fieldString(1, operation.targetId);
      writer.fieldRepeatedMessage(
        operation.kind === "inspectProxyCommand" ? 200 : 202,
        body.finish(),
      );
      return;
    case "approveProxyCommand":
      if (operation.challenge.length !== PROOF_TOKEN_BYTES)
        throw new RangeError("invalid challenge");
      body.fieldBytes(1, operation.challenge);
      writer.fieldRepeatedMessage(201, body.finish());
      return;
    case "listProxyApprovals":
      writer.fieldRepeatedMessage(203, EMPTY);
  }
}

const kinds = [undefined, "proxyCommand", "matchExec"] as const;
const states = [undefined, "clear", "required", "changed", "directiveRefused"] as const;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const digestHex = (bytes: Uint8Array) =>
  bytes.length === 0 || bytes.length === 32 ? hex(bytes) : invalid();
const decodeKind = (value: number): ProxyCommandKind => kinds[value] ?? invalid();

function readApproval(bytes: Uint8Array): ProxyCommandApproval {
  let targetId = "";
  let state: ProxyApprovalState | undefined;
  let kind: ProxyCommandKind | undefined;
  let commandText = "";
  let executablePath = "";
  let executableSha256 = "";
  let challenge: Uint8Array = EMPTY;
  let expiresInMs = 0;
  let refusedDirective = "";
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) targetId = stringValue(wire, reader);
    else if (field === 2) state = states[uintValue(wire, reader)] ?? invalid();
    else if (field === 3) kind = decodeKind(uintValue(wire, reader));
    else if (field === 4) commandText = stringValue(wire, reader);
    else if (field === 5) executablePath = stringValue(wire, reader);
    else if (field === 6) executableSha256 = digestHex(bytesValue(wire, reader));
    else if (field === 7) challenge = Uint8Array.from(bytesValue(wire, reader));
    else if (field === 8) expiresInMs = uintValue(wire, reader);
    else if (field === 9) refusedDirective = stringValue(wire, reader);
    else return invalid();
  });
  if (!state || !targetId) return invalid();
  const pending = state === "required" || state === "changed";
  if (pending !== (challenge.length === PROOF_TOKEN_BYTES && kind !== undefined && !!commandText))
    return invalid();
  if ((state === "directiveRefused") !== refusedDirective.length > 0) return invalid();
  return {
    targetId,
    state,
    ...(kind === undefined ? {} : { kind }),
    commandText,
    executablePath,
    executableSha256,
    challenge,
    expiresInMs,
    refusedDirective,
  };
}

function readRecord(bytes: Uint8Array): ProxyApprovalRecord {
  let targetId = "";
  let kind: ProxyCommandKind | undefined;
  let commandText = "";
  let executablePath = "";
  let executableSha256 = "";
  decodeMessage(bytes, (field, wire, reader) => {
    if (field === 1) targetId = stringValue(wire, reader);
    else if (field === 2) kind = decodeKind(uintValue(wire, reader));
    else if (field === 3) commandText = stringValue(wire, reader);
    else if (field === 4) executablePath = stringValue(wire, reader);
    else if (field === 5) executableSha256 = digestHex(bytesValue(wire, reader));
    else return invalid();
  });
  if (!targetId || !kind || !commandText || executableSha256.length !== 64) return invalid();
  return { targetId, kind, commandText, executablePath, executableSha256 };
}

/** Reply 111 (inspection or approval) and 112 (list or revoke). */
export function readProxyApprovalOutcome(field: 111 | 112, bytes: Uint8Array) {
  if (field === 111) return { kind: "proxyCommandApproval", value: readApproval(bytes) } as const;
  const approvals: ProxyApprovalRecord[] = [];
  decodeMessage(bytes, (number, wire, reader) => {
    if (number !== 1) return invalid();
    approvals.push(readRecord(bytesValue(wire, reader)));
  });
  return { kind: "proxyApprovals", value: approvals } as const;
}
