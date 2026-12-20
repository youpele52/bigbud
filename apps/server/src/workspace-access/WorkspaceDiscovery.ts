import { createHash } from "node:crypto";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type { Grant } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceOwnerEntry } from "./WorkspaceOwner.ts";
import { destinationPaths, isWorkspaceDestinationEntry } from "./WorkspaceDestination.paths.ts";

// The provider sees only opaque IDs, not owner identities, task handles or paths
// it can use to select arbitrary children. Each new edge came from a pinned listing.
export interface DiscoveredEntry extends WorkspaceDestinationSelection {
  readonly authority: Grant;
  readonly parent?: DiscoveredEntry;
  readonly depth: number;
}
const derived = new WeakMap<Grant, Grant>();
export const rootAuthority = (grant: Grant) => derived.get(grant) ?? grant;
export function scopedOperation(entry: DiscoveredEntry, operation: string): Grant | undefined {
  const { authority, destination } = entry;
  if (!["browse", "review", "worker-inspect", "worker-propose"].includes(authority.operation))
    return;
  const allowed =
    destination.scope === "subtree"
      ? operation === "list" || operation === "metadata"
      : operation === "inspect" ||
        (operation === "propose" && ["review", "worker-propose"].includes(authority.operation));
  if (!allowed) return;
  const grant = Object.freeze({ destination, operation });
  derived.set(grant, authority);
  return grant;
}

// A child cannot authorize another root or a sibling. Revalidate each ancestor
// before dispatch; the actual read/list still verifies the parent and leaf handles.
export function makeWorkspaceDiscovery(
  selected: readonly WorkspaceDestinationSelection[],
  grants: readonly Grant[],
  worker = false,
) {
  const entries = new Map<string, DiscoveredEntry>();
  for (const selection of selected) {
    const candidates = grants.filter((g) => g.destination.id === selection.destination.id);
    const authority =
      candidates.find((g) => g.operation === "review") ??
      candidates.find((g) => g.operation === "browse") ??
      (worker
        ? (candidates.find((g) => g.operation === "worker-propose") ??
          candidates.find((g) => g.operation === "worker-inspect"))
        : undefined);
    if (authority && selection.destination.scope === "subtree")
      entries.set(authority.destination.id, { ...selection, authority, depth: 0 });
  }
  function discover(parent: DiscoveredEntry, child: WorkspaceOwnerEntry) {
    const base = parent.destination;
    if (
      parent.depth >= 16 ||
      base.scope !== "subtree" ||
      base.suffix.length ||
      base.owner.platform === "win32" ||
      !isWorkspaceDestinationEntry(base, child.name) ||
      child.name.startsWith(".") ||
      child.name === "node_modules" ||
      child.name === "vendor" ||
      child.name.includes("\n") ||
      child.name.includes("\r")
    )
      return;
    const path = destinationPaths(base.owner.platform).join(base.canonicalRoot, child.name);
    if (path.length > 4096) return;
    const scope = child.kind === "directory" ? "subtree" : "file";
    const id = WorkspaceDestination.fields.id.make(
      createHash("sha256")
        .update(JSON.stringify([base.id, child.name, child.identity, scope]))
        .digest("hex"),
    );
    if (entries.has(id)) return id;
    if (entries.size >= 1024) return;
    const directory = scope === "subtree";
    const destination: WorkspaceDestination = Object.freeze({
      id,
      owner: base.owner,
      revision: base.revision,
      canonicalRoot: directory ? path : base.canonicalRoot,
      rootIdentity: directory ? child.identity : base.rootIdentity,
      scope,
      leafIdentity: child.identity,
      suffix: Object.freeze(directory ? [] : [child.name]),
    });
    entries.set(id, {
      destination,
      request: { scope, path, target: { executionTargetId: base.owner.executionTargetId } },
      authority: parent.authority,
      parent,
      depth: parent.depth + 1,
    });
    return id;
  }
  return { get: (id: string) => entries.get(id), discover, clear: () => entries.clear() };
}
