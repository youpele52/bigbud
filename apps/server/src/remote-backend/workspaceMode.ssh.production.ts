/**
 * W7 production workspace-mode reservation on SSH targets.
 *
 * The live production owner serves `workspace_mode_inspect` and
 * `workspace_mode_publish` (Request 47/48) for the exact target with the
 * request's own root: the host resolves the physical root, account and machine
 * identity again on every call, and a publication is only accepted against the
 * single-use observation of that target's inspection. Nothing in TypeScript
 * launches SSH; without a live owner every call reports `unavailable`.
 *
 * The store keeps the gate's laptop-runtime semantics (lazy claims that cannot
 * reach the host only log; an unsupported host is not reserved). It publishes
 * the canonical laptop-runtime claim and (U30) the unclaimed remote-runtime
 * conversion record; every other transition is refused on both sides.
 *
 * @module workspaceMode.ssh.production
 */
import { workspaceModeForSshOwnerClient } from "../ssh/sshOwnerClient.workspaceMode.ts";
import {
  readSshOwnerProductionOwner,
  type SshOwnerProductionRegistration,
} from "../ssh/sshOwnerProductionRegistry.ts";
import { withProductionWorkspaceOwner } from "../ws/wsSshOwnerProduction.workspace.ts";
import type { WorkspaceModeStore } from "./workspaceMode.record.ts";
import {
  makeRootSelectingSshWorkspaceModeStore,
  type WorkspaceModeSshOwner,
  type WorkspaceModeSshScope,
} from "./workspaceMode.ssh.owner.ts";

const TIMEOUT_MS = 15_000;

/** Routes each call to the live owner's client for the call's own exact target. */
export function makeProductionWorkspaceModeSshOwner(
  read: () => SshOwnerProductionRegistration | undefined = readSshOwnerProductionOwner,
): WorkspaceModeSshOwner {
  const forScope = (scope: WorkspaceModeSshScope) =>
    workspaceModeForSshOwnerClient(scope, {
      inspectSshOwnerWorkspaceMode: (input) =>
        withProductionWorkspaceOwner(read, scope.executionTargetId, (owner) =>
          owner.inspectSshOwnerWorkspaceMode(input),
        ),
      publishSshOwnerWorkspaceMode: (request) =>
        withProductionWorkspaceOwner(read, scope.executionTargetId, (owner) =>
          owner.publishSshOwnerWorkspaceMode(request),
        ),
    });
  return {
    inspectWorkspaceMode: (request, signal) =>
      forScope(request).inspectWorkspaceMode(request, signal),
    publishWorkspaceMode: (request, signal) =>
      forScope(request.observation).publishWorkspaceMode(request, signal),
  };
}

/** A production store for one SSH target whose root is chosen per inspection. */
export function makeProductionSshWorkspaceModeStore(
  executionTargetId: string,
  owner: WorkspaceModeSshOwner = makeProductionWorkspaceModeSshOwner(),
  timeoutMs = TIMEOUT_MS,
): WorkspaceModeStore {
  return makeRootSelectingSshWorkspaceModeStore(executionTargetId, owner, timeoutMs);
}
