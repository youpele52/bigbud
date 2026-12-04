import { isPreviewLeaseControl } from "./sshOwnerClient.codec.workspace.read.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

/**
 * Classification for the per-target connection gate: which owner codes are connection
 * failures (and of which kind), which verbs repair a connection, and which requests are
 * safe to run again after the connection was lost while they were in flight.
 *
 * @module sshOwnerClient.client.session.targetGate.codes
 */

/** The connection dropped or could not be dialled in time: reconnect with bounded attempts. */
export const TRANSPORT_CODES: ReadonlySet<string> = new Set([
  "transportLost",
  "connectionTimedOut",
]);

/**
 * The host could not be reached at all (connect phase: timed out, refused, no route). A first
 * dial reports it at once as a disconnected target with its cause, held briefly so a request
 * after a VPN or network change dials again; a reconnect of a lost connection keeps its bounded
 * attempts, then ends disconnected with this cause instead of an unexplained loss.
 */
export const UNREACHABLE_CODES: ReadonlySet<string> = new Set([
  "targetUnreachableTimedOut",
  "targetUnreachableRefused",
  "targetUnreachableNoRoute",
  "jumpHostUnreachable",
]);

/**
 * Capacity, not connectivity: the owner's grant budget or per-target lease cap, or the server's
 * `MaxSessions`, refused the request before anything started. The connection is fine; the gate
 * runs the request again when capacity frees up, within its deadline.
 */
export const CAPACITY_CODES: ReadonlySet<string> = new Set([
  "sessionQuota",
  "ownerCapacity",
  // The target's dial is under way (the owner answered at once instead of holding the pipe).
  "targetConnecting",
]);
/** A capacity refusal runs again after this pause, doubling up to the max. */
export const CAPACITY_PAUSE_MS = 100;
export const CAPACITY_PAUSE_MAX_MS = 2_000;

/** The user must sign in, unlock, trust or approve before the target can connect. */
export const USER_ACTION_CODES: ReadonlySet<string> = new Set([
  "authRequired",
  "trustRequired",
  "credentialRequired",
  "credentialRejected",
  "proxyCommandApprovalRequired",
  "proxyCommandChanged",
]);

/** Refusals no retry can fix: the target stays disconnected until the user acts. */
export const TERMINAL_CODES: ReadonlySet<string> = new Set([
  // A name that does not resolve will not resolve on the next attempt either.
  "targetHostUnresolved",
  "hostKeyChanged",
  "trustStoreReadOnly",
  "credentialAttemptsExhausted",
  "keyboardInteractiveUnsupported",
  "routeUnavailable",
  "configUnsupported",
  "directiveRefused",
  "targetDisconnected",
]);

/** The owner code on an error, by field (any module instance). */
export function gateCodeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { name, code, authMode } = error as { name?: unknown; code?: unknown; authMode?: unknown };
  // The in-app credential/trust prompt error converted from an owner refusal.
  if (name === "SshTargetAuthRequiredError")
    return authMode === "host-trust" ? "trustRequired" : "credentialRequired";
  return (name === "SshOwnerClientOwnerError" || name === "PickerProofOwnerError") &&
    typeof code === "string"
    ? code
    : undefined;
}

/**
 * A folder list (the dialling read) that timed out got no answer from the host. During a
 * silent loss that is a transport failure, not a reply: the handshake never counts it as
 * connected, and a caller's list (replay-safe) waits behind the reconnect and runs again
 * within its deadline instead of failing with its own `listTimedOut`.
 */
export function dialFailureOf(kind: string, error: unknown): unknown {
  if (kind !== "listFolders" || gateCodeOf(error) !== "listTimedOut") return error;
  return new SshOwnerClientOwnerError("connectionTimedOut");
}

export function isConnectionFailure(error: unknown): boolean {
  const code = gateCodeOf(error);
  return (
    code !== undefined &&
    (TRANSPORT_CODES.has(code) ||
      UNREACHABLE_CODES.has(code) ||
      USER_ACTION_CODES.has(code) ||
      TERMINAL_CODES.has(code))
  );
}

/** Connection-repair verbs: never held by the gate (they are how the user repairs it). */
export const REPAIR_KINDS: ReadonlySet<string> = new Set([
  "connect",
  "disconnect",
  "inspectTrust",
  "approveTrust",
  "inspectCredential",
  "credentialUnlockOpen",
  "credentialUnlockCommit",
  "credentialLock",
  "keyboardInteractiveBegin",
  "keyboardInteractiveAnswer",
  "keyboardInteractiveCancel",
]);

/**
 * Repair verbs whose success can make the target usable again (a sign-in, a trusted key, an
 * explicit Connect): the gate re-runs its handshake and then releases buffered requests.
 * Inspection verbs change nothing, so a prompt lookup never resets a waiting target.
 */
export const RESOLVING_KINDS: ReadonlySet<string> = new Set([
  "connect",
  "approveTrust",
  "credentialUnlockCommit",
  "keyboardInteractiveAnswer",
]);

/** Read-only verbs: running one twice changes nothing on the target. */
const REPLAY_SAFE_KINDS: ReadonlySet<string> = new Set([
  "listFolders",
  "listTerminalShells",
  "sampleSystemStatus",
  "proofSampleHealth",
  "proofTerminalStatus",
  "proofTerminalReplay",
  "proofTerminalCwd",
  "terminalInspect",
  "proofWorkspaceRead",
  "proofWorkspaceList",
  "proofWorkspaceSnapshot",
  "proofWorkspaceIndex",
  "proofWorkspaceContentSearch",
  "proofWorkspaceReadiness",
  "proofWorkspaceModeInspect",
  "proofOpencodeStatus",
  "gitUploadStatus",
  "terminalHookRelayStatus",
  "inspectTrust",
  "inspectCredential",
  "listTrustedTargets",
]);

/** Read-only Git actions, by name (fixed recipes and read templates); everything else mutates. */
const GIT_READ_ACTIONS: ReadonlySet<string> = new Set([
  "statusPorcelainV2",
  "statusPorcelainV2Nul",
  "isInsideWorkTree",
  "stagedNumstat",
  "unstagedNumstat",
  "untrackedNumstat",
  "originDefaultRef",
  "originRemoteUrl",
  "showToplevel",
  "diffStatus",
  "hasHead",
  "diffAgainstHead",
  "diffStaged",
  "diffUnstaged",
  "untrackedFileDiff",
  "localBranches",
  "commitLog",
  "upstreamRef",
  "unpushedShas",
  "commitSummary",
  "commitNumstat",
  "commitFileDiff",
  "showRefHead",
  "showRefRemote",
  "trackingRefs",
  "currentBranch",
  "originHeadShort",
  "originHeadRef",
  "worktreeList",
  "localBranchList",
  "remoteBranchList",
  "remoteNames",
  "remoteUrls",
  "branchMetadata",
  "rangeLog",
  "rangeDiffStat",
  "rangeDiffPatch",
  "stagedSummary",
  "stagedPatch",
  "revParseHead",
  "stashList",
]);

/** Whether `operation` may be sent again after its connection was lost mid-flight. */
export function isReplaySafe(operation: SshOwnerClientOperation): boolean {
  if (isPreviewLeaseControl(operation)) return false;
  if (operation.kind === "proofWorkspaceGit") return GIT_READ_ACTIONS.has(operation.action);
  return REPLAY_SAFE_KINDS.has(operation.kind);
}

export const gitReadActionsForTest = (): ReadonlySet<string> => GIT_READ_ACTIONS;
