// Internal only. A trusted adapter owns the descriptor lease, never the tool caller.
export interface WorkspaceOwnerBinding {
  readonly backend: "local" | "remote-agent" | "ssh";
  readonly hostId: string;
  readonly accountId: string;
  readonly generation: number;
  readonly rootIdentity: string;
  readonly canonicalRoot: string;
  readonly relativePath: string;
  readonly revision: number;
  readonly taskRevision: number;
  readonly leaseId: string;
  readonly publicationId?: string;
  readonly bindTicket?: (
    ticket: string,
    version: string,
    size: number,
    signal: AbortSignal,
  ) => Promise<void>;
}

export interface WorkspaceOwnerEntry {
  readonly name: string;
  readonly kind: "file" | "directory";
  readonly identity: string;
}

export type WorkspaceOwnerOperation =
  | { kind: "list"; maxEntries: number }
  | { kind: "read"; maxBytes: number }
  | { kind: "search"; maxBytes: number; literal: string }
  | { kind: "create"; bytes: Uint8Array }
  | { kind: "replace"; bytes: Uint8Array; expectedVersion: string };

export type WorkspaceOwnerResult =
  | { kind: "list"; entries: ReadonlyArray<WorkspaceOwnerEntry>; truncated: boolean }
  | { kind: "read"; bytes: Uint8Array; version: string }
  | { kind: "search"; byteOffset: number | null; version: string }
  | { kind: "written"; version: string }
  | {
      kind: "denied";
      reason:
        | "unsupported"
        | "invalid"
        | "stale"
        | "cancelled"
        | "conflict"
        | "failed"
        | "receipt-capacity";
    }
  | { kind: "outcome-unknown" };

export interface WorkspaceOwnerLease {
  readonly binding: WorkspaceOwnerBinding;
  readonly protocol: number;
  // Negotiated per owner AND authorized for this lease. No implicit capability inheritance.
  readonly capabilities: ReadonlySet<WorkspaceOwnerOperation["kind"]>;
  // Revalidate trust, connection, grant and descriptor identities at the owner, including
  // immediately before publication. No pathname argument, root-wide lookup or retry.
  readBounded(
    maxBytes: number,
    signal: AbortSignal,
  ): Promise<Extract<WorkspaceOwnerResult, { kind: "read" | "denied" }>>;
  listBounded?(
    maxEntries: number,
    signal: AbortSignal,
  ): Promise<Extract<WorkspaceOwnerResult, { kind: "list" | "denied" }>>;
  publish?(
    operation: Extract<WorkspaceOwnerOperation, { kind: "create" | "replace" }>,
    signal: AbortSignal,
  ): Promise<Extract<WorkspaceOwnerResult, { kind: "written" | "denied" | "outcome-unknown" }>>;
}

const limit = 512 * 1024;

function validLeaf(part: string) {
  return (
    part.length > 0 &&
    part !== "." &&
    part !== ".." &&
    Buffer.byteLength(part) <= 255 &&
    !part.includes("\0") &&
    !/[\\/:\p{Surrogate}]/u.test(part)
  );
}

export function matchesWorkspaceOwnerBinding(
  a: WorkspaceOwnerBinding,
  b: WorkspaceOwnerBinding,
  directory: boolean,
): boolean {
  return (
    ["local", "remote-agent", "ssh"].includes(a.backend) &&
    a.backend === b.backend &&
    a.publicationId === b.publicationId &&
    a.bindTicket === b.bindTicket &&
    (a.publicationId === undefined || /^[0-9a-f]{64}$/u.test(a.publicationId)) &&
    (["generation", "revision", "taskRevision"] as const).every(
      (key) => Number.isSafeInteger(a[key]) && a[key] >= 0 && a[key] === b[key],
    ) &&
    (["hostId", "accountId", "rootIdentity", "canonicalRoot", "leaseId"] as const).every(
      (key) => typeof a[key] === "string" && a[key].length > 0 && a[key] === b[key],
    ) &&
    !/\p{Surrogate}/u.test(a.canonicalRoot) &&
    typeof a.relativePath === "string" &&
    a.relativePath === b.relativePath &&
    (directory
      ? a.relativePath === ""
      : Buffer.byteLength(a.relativePath) <= 4095 && a.relativePath.split("/").every(validLeaf))
  );
}

export async function executeWorkspaceOwner(
  lease: WorkspaceOwnerLease | undefined,
  binding: WorkspaceOwnerBinding,
  operation: WorkspaceOwnerOperation,
  signal: AbortSignal,
): Promise<WorkspaceOwnerResult> {
  if (!lease || lease.protocol !== 1 || !lease.capabilities.has(operation.kind))
    return { kind: "denied", reason: "unsupported" };
  if (!matchesWorkspaceOwnerBinding(lease.binding, binding, operation.kind === "list"))
    return { kind: "denied", reason: "stale" };
  if (signal.aborted) return { kind: "denied", reason: "cancelled" };
  const invalid = { kind: "denied", reason: "invalid" } as const;
  switch (operation.kind) {
    case "list": {
      if (!lease.listBounded) return { kind: "denied", reason: "unsupported" };
      const { maxEntries } = operation;
      if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 256) return invalid;
      try {
        const result = await lease.listBounded(maxEntries, signal);
        if (signal.aborted) return { kind: "denied", reason: "cancelled" };
        if (result.kind === "denied") return result;
        if (result.entries.length > maxEntries || typeof result.truncated !== "boolean")
          return invalid;
        const names = new Set<string>();
        for (const entry of result.entries) {
          if (
            !validLeaf(entry.name) ||
            names.has(entry.name) ||
            !/^\d{1,20}:\d{1,20}:\d{1,30}$/u.test(entry.identity) ||
            (entry.kind !== "file" && entry.kind !== "directory")
          )
            return invalid;
          names.add(entry.name);
        }
        return result;
      } catch {
        return { kind: "denied", reason: "failed" };
      }
    }
    case "search":
    case "read": {
      const { maxBytes } = operation;
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > limit) return invalid;
      const literal = operation.kind === "search" ? operation.literal : undefined;
      if (operation.kind === "search" && (!literal || Buffer.byteLength(literal) > 1024))
        return invalid;
      try {
        const result = await lease.readBounded(maxBytes, signal);
        if (signal.aborted) return { kind: "denied", reason: "cancelled" };
        if (result.kind === "denied") return result;
        if (result.bytes.byteLength > maxBytes || !result.version) return invalid;
        if (literal === undefined) return result;
        const index = Buffer.from(result.bytes).indexOf(literal);
        return { kind: "search", byteOffset: index < 0 ? null : index, version: result.version };
      } catch {
        return { kind: "denied", reason: "failed" };
      }
    }
    case "create":
    case "replace": {
      if (!lease.publish) return { kind: "denied", reason: "unsupported" };
      if (
        operation.bytes.byteLength > limit ||
        (operation.kind === "replace" && !operation.expectedVersion)
      )
        return invalid;
      const bytes = new Uint8Array(operation.bytes);
      try {
        return await lease.publish(
          operation.kind === "create"
            ? { kind: "create", bytes }
            : { kind: "replace", bytes, expectedVersion: operation.expectedVersion },
          signal,
        );
      } catch {
        return { kind: "outcome-unknown" };
      }
    }
    default:
      return invalid;
  }
}
