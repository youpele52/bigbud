import { randomBytes } from "node:crypto";

import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import type {
  ServerApproveSshProxyCommandInput,
  ServerApproveSshProxyCommandResult,
  SshProxyApprovalChallenge,
} from "@bigbud/contracts/server/server.sshProxyApproval";

import {
  invalidChallenge,
  ownerFailure,
  SshOwnerOperationError,
} from "./sshOwnerOperation.errors.ts";
import type { SshOwnerClientProxyApprovalClient } from "./sshOwnerClient.client.proxyApproval.ts";
import type { ProxyCommandApproval } from "./sshOwnerClient.codec.proxyApproval.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import type { SshOwnerTargetDescriptor } from "./sshOwnerProductionClient.launch.ts";
import {
  readSshOwnerProductionOwner,
  type SshOwnerProductionRegistration,
} from "./sshOwnerProductionRegistry.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

/**
 * U27 step 4 / U32: an SSH alias whose config runs a command (an "other" `ProxyCommand` or an
 * applicable `Match exec`) binds only once the user approves that exact command text, executable
 * path and digest (v1.proxy_approval.proto). The owner's opaque challenge never reaches the web:
 * the UI gets a single-use id bound to one target. A directive with no approval form (U32) is a
 * typed refusal naming the directive.
 *
 * @module sshOwnerProductionProxyApproval
 */

/** Older servers appended the challenge JSON to this prefix. */
export const SSH_PROXY_APPROVAL_REQUIRED_PREFIX = "SSH command approval is required: ";
/** Value-free: the command text, executable path and digest travel as structured details. */
export const SSH_PROXY_APPROVAL_REQUIRED_MESSAGE = `SSH command approval is required for ${SSH_HOST_PHRASE}. Review the command in its SSH config to continue.`;
const PROXY_CODES = new Set(["proxyCommandApprovalRequired", "proxyCommandChanged"]);

interface PendingApproval {
  readonly targetId: string;
  readonly ownerToken: Uint8Array;
}

const approvals = new Map<string, PendingApproval>();
const MAX_PENDING = 64;

type ProductionRead = () => SshOwnerProductionRegistration | undefined;

const approvalClient = (read: ProductionRead): SshOwnerClientProxyApprovalClient => {
  const client = read()?.handle.proxyApprovals;
  if (!client) throw ownerFailure(new SshOwnerClientOwnerError("ownerUnavailable"));
  return client;
};

/** Whether an owner failure is one this module turns into a prompt or a named refusal. */
export const isProxyApprovalFailure = (error: unknown): error is SshOwnerClientOwnerError =>
  error instanceof SshOwnerClientOwnerError &&
  (PROXY_CODES.has(error.code) || error.code === "directiveRefused");

function challengeOf(approval: ProxyCommandApproval, challengeId: string) {
  return {
    challengeId,
    kind: approval.kind === "matchExec" ? "match-exec" : "proxy-command",
    commandText: approval.commandText,
    executablePath: approval.executablePath,
    executableSha256: approval.executableSha256,
    changed: approval.state === "changed",
  } satisfies SshProxyApprovalChallenge;
}

/** Turns an approval answer into the typed prompt or refusal; `clear` answers nothing. */
function raise(targetId: string, approval: ProxyCommandApproval): void {
  if (approval.state === "directiveRefused")
    throw new SshOwnerOperationError(
      "directiveRefused",
      `The SSH config for ${SSH_HOST_PHRASE} uses ${approval.refusedDirective}, which bigbud cannot run safely. Remove it for this host and retry.`,
    );
  if (approval.state === "clear") return;
  const challengeId = `rust-owner-proxy:${randomBytes(32).toString("base64url")}`;
  if (approvals.size >= MAX_PENDING) approvals.clear();
  approvals.set(challengeId, { targetId, ownerToken: Uint8Array.from(approval.challenge) });
  throw new SshTargetAuthRequiredError(
    targetId,
    "proxy-command",
    SSH_PROXY_APPROVAL_REQUIRED_MESSAGE,
    {
      target: targetId,
      proxyApproval: challengeOf(approval, challengeId),
    },
  );
}

/** An alias bind the owner refused for a command approval or a refused directive. */
export async function proxyApprovalRequired(
  descriptor: SshOwnerTargetDescriptor,
  targetId: string,
  error: SshOwnerClientOwnerError,
  read: ProductionRead = readSshOwnerProductionOwner,
): Promise<never> {
  if (descriptor.kind !== "alias") throw ownerFailure(error);
  raise(targetId, await approvalClient(read).inspect(descriptor.targetId));
  // The owner no longer needs anything: the next attempt binds.
  throw ownerFailure(error);
}

export async function approveProductionSshProxyCommand(
  input: ServerApproveSshProxyCommandInput,
  read: ProductionRead = readSshOwnerProductionOwner,
): Promise<ServerApproveSshProxyCommandResult> {
  const pending = approvals.get(input.challengeId);
  approvals.delete(input.challengeId);
  if (!pending || pending.targetId !== input.executionTargetId) throw invalidChallenge();
  if (input.cancel) return { message: "SSH command approval canceled." };
  try {
    // The answer names the next command this alias needs, if any.
    raise(pending.targetId, await approvalClient(read).approve(pending.ownerToken));
    return { message: "SSH command approved." };
  } catch (error) {
    if (error instanceof SshOwnerClientOwnerError && error.code === "operationDenied")
      throw invalidChallenge();
    throw error instanceof SshOwnerClientOwnerError ? ownerFailure(error) : error;
  }
}

/** Test-only reset of the pending approval map. */
export function resetProductionProxyApprovalsForTest(): void {
  approvals.clear();
}
