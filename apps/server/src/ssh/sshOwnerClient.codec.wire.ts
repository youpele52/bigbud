import {
  requireWireType,
  WireWriter,
  type WireReader,
} from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { sshOwnerErrorMessage } from "./sshOwnerErrorMessages.ts";

export const message = (field: number, write: (writer: WireWriter) => void) => {
  const body = new WireWriter();
  write(body);
  const frame = new WireWriter();
  frame.fieldRepeatedMessage(field, body.finish());
  return frame.finish();
};

export const PROOF_TOKEN_BYTES = 32;
export const EMPTY: Uint8Array = new Uint8Array();
const wireErrorCodes = [
  undefined,
  "ownerUnavailable",
  "operationDenied",
  "invalidOperands",
  "targetDisconnected",
  "configUnsupported",
  "trustRequired",
  "hostKeyChanged",
  "trustStoreReadOnly",
  "authRequired",
  "transportLost",
  "listFailed",
  "staleGeneration",
  "storageUnavailable",
  "outcomeUnknown",
  "listTimedOut",
  "listPathUnavailable",
  "listInvalidOutput",
  "workspacePathDenied",
  "workspaceReadFailed",
  "workspaceFileTooLarge",
  "workspaceWriteFailed",
  "proofRipgrepUnavailable",
  "proofDeploymentTimeout",
  "proofDeploymentOutputLimit",
  "listCancelled",
  "healthCancelled",
  "routeUnavailable",
  "sessionQuota",
  "windowsPasswordUnsupported",
  "keyboardInteractiveUnsupported",
  "ownerRetirementUnverified",
  "shellTimedOut",
  "shellCancelled",
  "targetUnknown",
  "targetMismatch",
  "paneUnrecoverable",
  "targetHostUnresolved",
  "providerExecutableUnavailable",
] as const;
/** Lane-allocated codes past the dense table (W2 T-term owns 55–58, U24 peer 59–62,
 * in-app credentials 79–81, owner artifact identity 82, U27/U32 proxy approval 83–85,
 * U26 keyboard-interactive 86–87, connection states 91–94, E4b full reads 95–97, E4e host tool 98, unreachable 99–102). */
const sparseErrorCodes = {
  79: "credentialRequired",
  80: "credentialRejected",
  81: "credentialAttemptsExhausted",
  82: "ownerArtifactMismatch",
  83: "proxyCommandApprovalRequired",
  84: "proxyCommandChanged",
  85: "directiveRefused",
  86: "keyboardInteractivePromptExpired",
  87: "keyboardInteractivePromptLimit",
  55: "terminalShellUnavailable",
  56: "terminalLimit",
  91: "ownerCapacity",
  92: "targetConnecting",
  95: "workspaceFileChanged",
  96: "workspaceHashToolUnavailable",
  97: "workspaceReadTimedOut",
  98: "workspaceHostToolUnavailable",
  99: "targetUnreachableTimedOut",
  100: "targetUnreachableRefused",
  101: "targetUnreachableNoRoute",
  102: "jumpHostUnreachable",
  59: "peerKeyCorrupt",
  60: "peerPinUnknown",
  61: "peerPinMismatch",
  62: "peerAuthRefused",
} as const;

export type SshOwnerClientOwnerErrorCode =
  | Exclude<(typeof wireErrorCodes)[number], undefined>
  | (typeof sparseErrorCodes)[keyof typeof sparseErrorCodes]
  | "versionIncompatible"
  | "profileMismatch"
  | "protocolError"
  /** Client-only: the session queue is full, or a request waited past its turn deadline. */
  | "ownerBusy"
  /** Client-only: the connection dropped mid-request and the request is unsafe to resend. */
  | "connectionLostNotRetried"
  /** Client-only: the target did not connect (or a request's wait for it ended) in time. */
  | "connectionTimedOut";

const jumpStages = [
  undefined,
  "admission",
  "forward",
  "handshake",
  "listing",
  "retirement",
] as const;
type JumpStage = Exclude<(typeof jumpStages)[number], undefined>;
export type JumpFailure = { readonly leg: number; readonly stage: JumpStage };

export const decodeJumpStage = (value: number): JumpStage => jumpStages[value] ?? invalid();

export class SshOwnerClientOwnerError extends Error {
  constructor(
    readonly code: SshOwnerClientOwnerErrorCode,
    readonly jumpFailure?: JumpFailure,
  ) {
    // Plain text for any surface that shows it; the typed `code` stays for logic and logs.
    super(sshOwnerErrorMessage(code));
    this.name = "SshOwnerClientOwnerError";
  }
}

export const invalid = (): never => {
  throw new SshOwnerClientOwnerError("protocolError");
};
export const bytesValue = (wire: number, reader: WireReader) => {
  requireWireType(wire, 2);
  return reader.bytesValue();
};
export const stringValue = (wire: number, reader: WireReader) => {
  requireWireType(wire, 2);
  return reader.string();
};
export const uintValue = (wire: number, reader: WireReader) => {
  requireWireType(wire, 0);
  return reader.uint();
};
export const boolValue = (wire: number, reader: WireReader) => {
  const value = uintValue(wire, reader);
  if (value !== 0 && value !== 1) return invalid();
  return value === 1;
};

export const decodeOwnerError = (value: number) =>
  wireErrorCodes[value] ?? sparseErrorCodes[value as keyof typeof sparseErrorCodes] ?? invalid();
