import { ServerListRemoteFoldersError } from "@bigbud/contracts/server/server.remoteFolders";

import { sshRpcFailure } from "./sshErrorDetails.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";
import { sshOwnerErrorMessage } from "./sshOwnerErrorMessages.ts";
import {
  PickerProofStartupConfigError,
  PickerProofStartupRetirementError,
} from "./sshOwnerPickerProof.startupDiagnostic.ts";
import {
  PickerProofOwnerError,
  type PickerProofOwnerErrorCode,
  type JumpFailure,
} from "./sshOwnerPickerProof.codec.wire.ts";

/** Keep startup and subsequent owner failures distinct, without surfacing private startup operands. */
export class SshOwnerOperationError extends Error {
  constructor(
    readonly code:
      | "startupFailed"
      | "closed"
      | "unsupportedTarget"
      | "invalidChallenge"
      | "busy"
      | "ownerFailure"
      | "aliasChanged"
      | PickerProofOwnerErrorCode,
    message: string,
    cause?: PickerProofOwnerError,
  ) {
    super(message, { cause });
    this.name = "SshOwnerOperationError";
  }
}

export const invalidChallenge = () =>
  new SshOwnerOperationError(
    "invalidChallenge",
    "SSH host trust approval expired or is invalid. Check the host key again.",
  );

const jumpStageText = {
  admission: "checking the route settings and trust",
  forward: "opening the forward from the preceding hop",
  handshake: "connecting and verifying the server",
  listing: "listing folders",
  retirement: "closing the connection",
} as const satisfies Record<JumpFailure["stage"], string>;

function jumpFailureMessage(
  failure: JumpFailure,
  code: PickerProofOwnerErrorCode,
  message: string,
) {
  const location = failure.leg === 0 ? "SSH jump route" : `SSH route hop ${failure.leg}`;
  const detail =
    code === "trustRequired"
      ? "This route requires an approved host key for each hop before connecting."
      : message;
  return `${location} failed while ${jumpStageText[failure.stage]}. ${detail}`;
}

export function ownerFailure(error: unknown) {
  // The typed in-app credential prompt keeps its text, auth mode and details for the web.
  if (error instanceof SshTargetAuthRequiredError) return error;
  if (error instanceof PickerProofOwnerError) {
    // Its own plain text (a host-named one, such as a fenced host's, is kept).
    const message = error.message || sshOwnerErrorMessage(error.code);
    return new SshOwnerOperationError(
      error.code,
      error.jumpFailure ? jumpFailureMessage(error.jumpFailure, error.code, message) : message,
      error,
    );
  }
  return new SshOwnerOperationError("ownerFailure", "The SSH owner operation failed.");
}

export function startupFailure(error: unknown) {
  if (error instanceof PickerProofStartupConfigError) {
    return new SshOwnerOperationError(error.code, error.message, error);
  }
  if (error instanceof PickerProofStartupRetirementError) {
    return new SshOwnerOperationError(error.code, error.message, error);
  }
  const cause =
    error instanceof PickerProofOwnerError ? new PickerProofOwnerError(error.code) : undefined;
  if (cause?.code === "configUnsupported") return ownerFailure(cause);
  return new SshOwnerOperationError(
    "startupFailed",
    cause === undefined
      ? "The SSH owner failed to start."
      : `The SSH owner failed to start (${cause.code}).`,
    cause,
  );
}

const folderCodes = {
  startupFailed: "sshOwnerUnavailable",
  ownerUnavailable: "sshOwnerUnavailable",
  versionIncompatible: "sshOwnerUnavailable",
  closed: "sshOwnerUnavailable",
  configUnsupported: "sshConfigUnsupported",
  aliasChanged: "sshAliasChanged",
  routeUnavailable: "sshRouteUnavailable",
  hostKeyChanged: "sshHostKeyChanged",
  trustStoreReadOnly: "sshTrustStoreReadOnly",
  authRequired: "sshAuthenticationRejected",
  keyboardInteractiveUnsupported: "sshKeyboardInteractiveUnsupported",
  ownerRetirementUnverified: "sshOwnerRetirementUnverified",
  windowsPasswordUnsupported: "sshWindowsPasswordUnsupported",
  sessionQuota: "sshSessionQuota",
  transportLost: "sshTransportLost",
  // An unreachable host keeps the picker's connection category; its cause is in `ssh`.
  targetUnreachableTimedOut: "sshTransportLost",
  targetUnreachableRefused: "sshTransportLost",
  targetUnreachableNoRoute: "sshTransportLost",
  jumpHostUnreachable: "sshTransportLost",
} as const satisfies Partial<
  Record<SshOwnerOperationError["code"], ServerListRemoteFoldersError["code"]>
>;

/** Preserve actionable error categories across the authenticated folder-picker RPC boundary. */
export function folderLookupFailure(cause: unknown) {
  const code =
    cause instanceof SshOwnerOperationError && Object.hasOwn(folderCodes, cause.code)
      ? folderCodes[cause.code as keyof typeof folderCodes]
      : undefined;
  return new ServerListRemoteFoldersError({
    // Value-free message; the reason and specifics (prompt challenge, raw output) go in `ssh`.
    ...sshRpcFailure(cause, "The SSH owner operation failed."),
    ...(code ? { code } : {}),
  });
}
