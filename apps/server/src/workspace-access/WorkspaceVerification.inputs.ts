import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import { executeWorkspaceOwner } from "./WorkspaceOwner.ts";
import { workspaceOwnerBinding } from "./WorkspaceOwner.lease.ts";
import type { WorkspaceFileServices } from "./WorkspaceFileDispatcher.ts";
import { scopedOperation, type DiscoveredEntry } from "./WorkspaceDiscovery.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type { Binding } from "./WorkspaceTaskAccess.types.ts";

// A dependency may come only from an already read, versioned ID. Never derive
// another filesystem lookup from source text, module resolution or a directory.
export function verificationInputs(
  services: WorkspaceFileServices,
  selected: readonly WorkspaceDestinationSelection[],
  discovery: { get: (id: string) => DiscoveredEntry | undefined },
  versions: Map<string, string>,
) {
  return async (
    id: string,
    binding: Binding,
    signal: AbortSignal,
    subject?: WorkspaceDestinationSelection["destination"],
  ) => {
    const version = versions.get(id);
    const edge = discovery.get(id);
    const source = edge ?? selected.find((item) => item.destination.id === id);
    if (!source || !version || signal.aborted) return;
    const d = source.destination;
    if (d.scope !== "file" || !d.leafIdentity || d.suffix.length !== 1) return;
    if (
      subject &&
      (subject.id === id ||
        subject.leafIdentity === d.leafIdentity ||
        subject.rootIdentity !== d.rootIdentity ||
        subject.canonicalRoot !== d.canonicalRoot ||
        subject.projectId !== d.projectId ||
        subject.worktreePath !== d.worktreePath ||
        !isDeepStrictEqual(subject.owner, d.owner))
    )
      return;
    const grant = edge
      ? scopedOperation(edge, "inspect")
      : { destination: d, operation: "inspect" };
    if (!grant) return;
    const authorize = () => Effect.runPromise(services.access.authorize(binding, grant));
    await authorize();
    for (let parent = edge?.parent; parent; parent = parent.parent) {
      if (
        signal.aborted ||
        (await Effect.runPromise(services.resolver.revalidate(parent.request, parent.destination)))
          .status !== "resolved"
      )
        return;
    }
    if (
      signal.aborted ||
      (await Effect.runPromise(services.resolver.revalidate(source.request, d))).status !==
        "resolved"
    )
      return;
    const result = await services.withLease(grant, binding, signal, (lease) =>
      executeWorkspaceOwner(
        lease,
        workspaceOwnerBinding(d, binding),
        { kind: "read", maxBytes: 524288 },
        signal,
      ),
    );
    if (
      result.kind !== "read" ||
      version !== result.version ||
      versions.get(id) !== version ||
      signal.aborted
    )
      return;
    await authorize();
    return { version, name: d.suffix[0]!, bytes: result.bytes, authorize };
  };
}
