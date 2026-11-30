import { isRemoteAgentExecutionTarget } from "../remote-agent/remoteAgentDefault.ts";
import type { SshOwnerClientBoundTarget } from "../ssh/sshOwnerClient.client.session.types.ts";
import { SshOwnerClientOwnerError } from "../ssh/sshOwnerClient.codec.wire.ts";
import { readSshOwnerProductionOwner } from "../ssh/sshOwnerProductionRegistry.ts";
import { descriptorServesTarget } from "../ssh/sshOwnerProductionTargets.ts";
import type { ProductionOwnerSource } from "../ssh/sshShellRunner.production.ts";
import type { WorkspaceTarget } from "../workspace-target/workspaceTarget.ts";
import {
  makeAcpTerminalApprovalProducer,
  type AcpTerminalApprovalProducer,
} from "./remoteWorkspaceAcpApproval.ts";
import { makeProductionAcpTerminalOwner } from "./remoteWorkspaceAcpTerminal.owner.production.ts";
import type { AcpTerminalSshOwner } from "./remoteWorkspaceAcpTerminal.owner.ts";
import type { SessionFsOwnerWorkspace } from "./remoteWorkspaceSessionFsBridge.owner.ts";

/**
 * W2 T-shell production ACP bridge composition. Under production activation an
 * `ssh:` remote workspace gets the same selected ACP bridge as the dev fixture:
 * bounded reads and writes through the live owner's workspace verbs (T-files)
 * on the exact target and the session's own root, and the approved `pwd`
 * terminal through the owner's ACP exec lease. There is no legacy fallback.
 *
 * @module remoteWorkspaceAcpBridge.production
 */
export interface ProductionAcpWorkspace {
  readonly sessionFsOwner: SessionFsOwnerWorkspace;
  readonly terminalOwner: AcpTerminalSshOwner;
  readonly producer: AcpTerminalApprovalProducer;
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** True when this workspace must use the production owner bridge. */
export function usesProductionAcpBridge(target: WorkspaceTarget): boolean {
  return (
    target.location === "remote" &&
    target.executionTargetId.startsWith("ssh:") &&
    !isRemoteAgentExecutionTarget(target.executionTargetId)
  );
}

export function makeProductionAcpWorkspace(input: {
  readonly targetId: string;
  readonly workspaceRoot: string;
  readonly owner?: ProductionOwnerSource;
}): ProductionAcpWorkspace {
  const read = input.owner ?? readSshOwnerProductionOwner;
  const { targetId, workspaceRoot } = input;
  // The generation observed on the latest resolution; approvals are bound to it.
  let generation = "";
  const resolve = async (): Promise<{ epoch: Uint8Array; bound: SshOwnerClientBoundTarget }> => {
    const live = read();
    if (!live) throw new SshOwnerClientOwnerError("ownerUnavailable");
    const descriptor = await live.descriptorFor(targetId);
    if (!descriptorServesTarget(descriptor, targetId))
      throw new SshOwnerClientOwnerError("targetMismatch");
    // Resolved once per ACP operation set; each operation carries its own lifetime.
    return {
      epoch: live.handle.ownerEpoch,
      bound: live.handle.target(descriptor, { signal: undefined }),
    };
  };
  const sessionFsOwner: SessionFsOwnerWorkspace = {
    targetId,
    workspaceRoot,
    withOwner: async (id, use) => {
      if (id !== targetId) throw new SshOwnerClientOwnerError("targetMismatch");
      const { epoch, bound } = await resolve();
      generation = hex(bound.generation);
      // The session-FS fence compares owner epoch and target generation.
      return use({
        ownerEpoch: epoch,
        get trackedGitTargetGeneration() {
          return hex(bound.generation);
        },
        probeSshOwnerWorkspaceReadiness: (request) =>
          bound.probeSshOwnerWorkspaceReadiness(request),
        readSshOwnerWorkspaceFile: (request) => bound.readSshOwnerWorkspaceFile(request),
        writeSshOwnerWorkspaceFile: (request) => bound.writeSshOwnerWorkspaceFile(request),
        createSshOwnerWorkspaceDirectory: (request) =>
          bound.createSshOwnerWorkspaceDirectory(request),
        deleteSshOwnerWorkspaceEntry: (request) => bound.deleteSshOwnerWorkspaceEntry(request),
      });
    },
  };
  return {
    sessionFsOwner,
    terminalOwner: makeProductionAcpTerminalOwner({ targetId, workspaceRoot, owner: read }),
    producer: makeAcpTerminalApprovalProducer({
      targetId,
      workspaceRoot,
      generation: () => generation,
    }),
  };
}
