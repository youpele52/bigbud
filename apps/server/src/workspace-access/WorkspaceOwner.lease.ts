import type {
  WorkspaceOwnerBinding,
  WorkspaceOwnerLease,
  WorkspaceOwnerResult,
} from "./WorkspaceOwner.ts";
import {
  executeAuthenticatedWorkspaceRead,
  type VerifiedReadOwner,
} from "./WorkspaceOwner.agent.ts";
import type { Binding, Grant } from "./WorkspaceTaskAccess.types.ts";

import { publishApprovedWorkspaceFile, type VerifiedCreateOwner } from "./WorkspaceOwner.create.ts";

export function workspaceOwnerBinding(
  destination: Grant["destination"],
  task: Pick<Binding, "revision" | "handle" | "publicationId" | "bindTicket">,
): WorkspaceOwnerBinding {
  const { owner } = destination;
  return Object.freeze({
    backend: owner.executionTargetId === "local" ? "local" : "remote-agent",
    hostId: owner.hostIdentity,
    accountId: owner.accountIdentity,
    generation: owner.bindingRevision,
    canonicalRoot: destination.canonicalRoot,
    rootIdentity: destination.rootIdentity,
    relativePath: destination.suffix.join("/"),
    revision: destination.revision,
    taskRevision: task.revision,
    leaseId: task.handle,
    ...(task.bindTicket ? { bindTicket: task.bindTicket } : {}),
    ...(task.publicationId !== undefined ? { publicationId: task.publicationId } : {}),
  });
}

// Adapter for WorkspaceFileDispatcher.withLease. The authority must validate the task
// and the authenticated transport together on every call, not just consult cached metadata.
type AuthorizeRead = (
  grant: Grant,
  task: Binding,
  signal: AbortSignal,
  expected: WorkspaceOwnerBinding,
) => Promise<VerifiedReadOwner | undefined>;

export function makeWorkspaceOwnerReadLease(authorize: AuthorizeRead) {
  return makeReadLease(authorize, false);
}
export function makeWorkspaceOwnerDirectoryLease(authorize: AuthorizeRead) {
  return makeReadLease(authorize, true);
}

function makeReadLease(authorize: AuthorizeRead, directory: boolean) {
  return async (
    grant: Grant,
    task: Binding,
    signal: AbortSignal,
    use: (lease: WorkspaceOwnerLease) => Promise<WorkspaceOwnerResult>,
  ): Promise<WorkspaceOwnerResult> => {
    const { destination, operation } = grant;
    const { owner, leafIdentity } = destination;
    if (
      (owner.platform !== "darwin" && owner.platform !== "linux") ||
      (directory
        ? operation !== "list" ||
          destination.scope !== "subtree" ||
          destination.suffix.length !== 0 ||
          leafIdentity !== destination.rootIdentity
        : operation !== "inspect" || destination.scope !== "file") ||
      !leafIdentity ||
      owner.backendId !== task.backendId ||
      !task.handle
    )
      return { kind: "denied", reason: "unsupported" };
    const binding = workspaceOwnerBinding(destination, task);
    let active = true;
    const lifetime = new AbortController();
    const execute = async (
      action: { kind: "list"; maxEntries: number } | { kind: "read"; maxBytes: number },
      abort: AbortSignal,
    ): Promise<WorkspaceOwnerResult> => {
      if (!active || (action.kind === "list") !== directory)
        return { kind: "denied", reason: "stale" };
      active = false;
      return executeAuthenticatedWorkspaceRead(
        binding,
        action,
        async (_, deadline) => {
          const current = await authorize(grant, task, deadline, binding);
          return current?.leafIdentity === leafIdentity ? current : undefined;
        },
        AbortSignal.any([signal, abort, lifetime.signal]),
      );
    };
    try {
      return await use({
        binding,
        protocol: 1,
        capabilities: new Set([directory ? "list" : "read"]),
        async readBounded(maxBytes, abort) {
          const result = await execute({ kind: "read", maxBytes }, abort);
          return result.kind === "read" || result.kind === "denied"
            ? result
            : { kind: "denied", reason: "failed" };
        },
        async listBounded(maxEntries, abort) {
          const result = await execute({ kind: "list", maxEntries }, abort);
          return result.kind === "list" || result.kind === "denied"
            ? result
            : { kind: "denied", reason: "failed" };
        },
      });
    } finally {
      active = false;
      lifetime.abort();
    }
  };
}

// A replacement grant never authorizes a sibling proposal. The coordinator must
// separately admit a create grant for the literal user-approved nonexistent file.
export function makeWorkspaceOwnerCreateLease(
  authorize: (
    grant: Grant,
    task: Binding,
    signal: AbortSignal,
    expected: WorkspaceOwnerBinding,
  ) => Promise<VerifiedCreateOwner | undefined>,
) {
  return async (
    grant: Grant,
    task: Binding,
    signal: AbortSignal,
    use: (lease: WorkspaceOwnerLease) => Promise<WorkspaceOwnerResult>,
  ): Promise<WorkspaceOwnerResult> => {
    const { destination, operation } = grant;
    const { owner, leafIdentity, suffix } = destination;
    if (
      signal.aborted ||
      (owner.platform !== "darwin" && owner.platform !== "linux") ||
      operation !== "create" ||
      destination.scope !== "file" ||
      leafIdentity !== null ||
      owner.backendId !== task.backendId ||
      !task.handle ||
      suffix.length !== 1 ||
      !suffix[0] ||
      suffix[0].includes("/")
    )
      return { kind: "denied", reason: "unsupported" };
    const binding = workspaceOwnerBinding(destination, task);
    let active = true;
    const lifetime = new AbortController();
    try {
      return await use({
        binding,
        protocol: 1,
        capabilities: new Set(["create"]),
        async readBounded() {
          return { kind: "denied", reason: "unsupported" };
        },
        async publish(action, abort) {
          if (!active || action.kind !== "create") return { kind: "denied", reason: "stale" };
          active = false;
          return publishApprovedWorkspaceFile(
            binding,
            action.bytes,
            (deadline) => authorize(grant, task, deadline, binding),
            AbortSignal.any([signal, abort, lifetime.signal]),
          );
        },
      });
    } finally {
      active = false;
      lifetime.abort();
    }
  };
}
