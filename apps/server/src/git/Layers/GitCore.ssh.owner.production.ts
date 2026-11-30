import { workspaceGitForSshOwnerClient } from "../../ssh/sshOwnerClient.git.ts";
import { readSshOwnerProductionOwner } from "../../ssh/sshOwnerProductionRegistry.ts";
import {
  type ProductionOwnerSource,
  withProductionShellTarget,
} from "../../ssh/sshShellRunner.production.ts";
import type { DirectWorkspaceGitOwner } from "./GitCore.ssh.owner.ts";

/**
 * C06 (B): direct workspace Git on an SSH target through the live production owner. Every
 * request resolves the exact target (`resolveProductionTargetDescriptor` via the registry) and
 * sends the fixed `workspace_git` recipe with the project's workspace root; the owner admits it
 * under that root only, with its fixed environment, guard, deadline and output cap. A missing
 * owner or an unresolvable target rejects before anything is sent; there is no fallback.
 *
 * @module GitCore.ssh.owner.production
 */
export function makeProductionWorkspaceGitOwner(
  owner: ProductionOwnerSource = readSshOwnerProductionOwner,
): Required<DirectWorkspaceGitOwner> {
  // The request's own signal (Effect interruption) reaches the target's waits and the queue.
  // Across an owner loss a never-sent request runs once on the respawned owner; a sent
  // mutation is never repeated (`withProductionShellTarget`).
  type Git = ReturnType<typeof workspaceGitForSshOwnerClient>;
  const on = <A>(executionTargetId: string, signal: AbortSignal, use: (git: Git) => Promise<A>) =>
    withProductionShellTarget(
      owner,
      executionTargetId,
      (bound) => use(workspaceGitForSshOwnerClient(bound)),
      signal,
    );
  return {
    execute: (request, signal) =>
      on(request.executionTargetId, signal, (git) => git.execute(request, signal)),
    statusMetadata: {
      execute: (request, signal) =>
        on(request.executionTargetId, signal, (git) => git.statusMetadata.execute(request, signal)),
    },
    mutation: {
      execute: (request, signal) =>
        on(request.executionTargetId, signal, (git) => git.mutation.execute(request, signal)),
    },
    pathRead: {
      execute: (request, signal) =>
        on(request.executionTargetId, signal, (git) => git.pathRead.execute(request, signal)),
    },
    template: {
      execute: (request, signal) =>
        on(request.executionTargetId, signal, (git) => git.template.execute(request, signal)),
    },
    history: {
      execute: (request, signal) =>
        on(request.executionTargetId, signal, (git) => git.history.execute(request, signal)),
    },
    diffRead: {
      execute: (request, signal) =>
        on(request.executionTargetId, signal, (git) => git.diffRead.execute(request, signal)),
    },
  };
}
