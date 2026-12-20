import { isDeepStrictEqual } from "node:util";
import { Effect, Schema } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { WorkspaceReferenceEntry } from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { destinationPaths } from "./WorkspaceDestination.paths.ts";
import type {
  WorkspaceDestinationResolver,
  WorkspaceDestinationRequest,
} from "./WorkspaceDestinationResolver.ts";
import type { WorkspaceDestinationSelection } from "./WorkspaceDestination.references.ts";
import type { WorkspaceIsolationSelection } from "./WorkspaceIsolationSelection.ts";
import type { Caller } from "./WorkspaceTaskAccess.types.ts";

const Pin = Schema.Struct({
  entry: WorkspaceReferenceEntry,
  destination: WorkspaceDestination,
  base: Schema.optional(WorkspaceDestination),
  alias: Schema.optional(Schema.String),
  projectRoot: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
});
type Access = typeof WorkspaceTaskAccess.Service;
type Resolver = typeof WorkspaceDestinationResolver.Service;
type Isolation = typeof WorkspaceIsolationSelection.Service;
type Store = { sql: SqlClient.SqlClient; resolver: Resolver; isolation: Isolation };
const stores = new WeakMap<Access["inspect"], Store>();
export function registerWorkspacePins(access: Access, store: Store) {
  stores.set(access.inspect, store);
}
export function hasWorkspacePins(access: Access) {
  return stores.has(access.inspect);
}
const lifetime = 30 * 24 * 60 * 60;
export const persistWorkspacePin = Effect.fn("persistWorkspacePin")(
  function* (
    access: Access,
    caller: Caller,
    entry: WorkspaceReferenceEntry,
    selection: WorkspaceDestinationSelection,
    project?: { title: string; root: string },
  ) {
    const store = stores.get(access.inspect);
    if (!store) return true;
    const { sql, isolation } = store;
    const { backendId, threadId } = caller;
    const provider = isolation.providerFor(threadId);
    if (!provider || isolation.disabled) return false;
    const { request, destination } = selection;
    const snapshot = JSON.stringify({
      entry,
      destination,
      ...("projectId" in request
        ? { base: request.file?.base, projectRoot: project?.root, title: project?.title }
        : "alias" in request.target
          ? { alias: request.target.alias }
          : {}),
    });
    if (snapshot.length > 32768) return false;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM workspace_reference_pins WHERE expires_at<=unixepoch()`;
        const rows =
          yield* sql`INSERT INTO workspace_reference_pins(id,backend_id,thread_id,provider,snapshot,created_at,expires_at)
   SELECT ${destination.id},${backendId},${threadId},${provider},${snapshot},unixepoch(),unixepoch()+${lifetime}
   WHERE EXISTS(SELECT 1 FROM workspace_isolation_fences WHERE thread_id=${threadId} AND provider=${provider})
   AND (SELECT count(*) FROM workspace_reference_pins)<4096
   AND (SELECT count(*) FROM workspace_reference_pins WHERE backend_id=${backendId} AND thread_id=${threadId})<128 RETURNING id`;
        return rows.length === 1;
      }),
    );
  },
  Effect.orElseSucceed(() => false),
);

// Rebuild the selector from verified typed facts, never deserialize an executable
// resolver request. Only the connection generation may differ (restart or reconnect).
export const restoreWorkspacePin = Effect.fn("restoreWorkspacePin")(
  function* (access: Access, caller: Caller, entry: WorkspaceReferenceEntry) {
    const store = stores.get(access.inspect);
    if (!store) return null;
    const { sql, resolver, isolation } = store;
    const { threadId, backendId } = caller;
    const id = entry.workspace.destinationId;
    const provider = isolation.providerFor(threadId);
    if (!provider || backendId !== resolver.localOwner?.backendId) return null;
    const load = Effect.gen(function* () {
      if (
        isolation.disabled ||
        !isolation.active(threadId) ||
        isolation.providerFor(threadId) !== provider
      )
        return null;
      const [row] = yield* sql<{
        snapshot: string;
      }>`SELECT r.snapshot FROM workspace_reference_pins r
   JOIN workspace_isolation_fences f ON f.thread_id=r.thread_id AND f.provider=r.provider
   JOIN projection_threads t ON t.thread_id=r.thread_id JOIN projection_projects p ON p.project_id=t.project_id
   WHERE r.id=${id} AND r.backend_id=${backendId} AND r.thread_id=${threadId} AND r.provider=${provider}
   AND r.created_at<=unixepoch() AND r.expires_at>unixepoch()
   AND t.runtime_mode='approval-required' AND json_extract(t.model_selection_json,'$.provider')=${provider}
   AND COALESCE(t.provider_runtime_execution_target_id,t.execution_target_id,'local')='local'
   AND t.archived_at IS NULL AND t.deleting_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.deleting_at IS NULL`;
      return row?.snapshot ?? null;
    });
    const snapshot = yield* load;
    if (!snapshot) return null;
    const pin = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Pin))(snapshot, {
      onExcessProperty: "error",
    });
    const old = pin.destination;
    if (
      !isDeepStrictEqual(pin.entry, entry) ||
      old.id !== id ||
      old.owner.backendId !== backendId ||
      old.owner.hostIdentity !== entry.workspace.hostId ||
      !old.leafIdentity ||
      old.revision !== old.owner.bindingRevision ||
      destinationPaths(old.owner.platform).join(old.canonicalRoot, ...old.suffix) !== entry.path
    )
      return null;
    const target = pin.alias
      ? { alias: pin.alias }
      : { executionTargetId: old.owner.executionTargetId };
    const owner = yield* resolver.resolveOwner(target);
    if (!isDeepStrictEqual(owner, { ...old.owner, bindingRevision: owner.bindingRevision }))
      return null;
    const expected = { ...old, owner, revision: owner.bindingRevision };
    let request: WorkspaceDestinationRequest;
    if (old.projectId) {
      if (!pin.title || !pin.projectRoot || pin.alias) return null;
      const catalog = yield* resolver.search(pin.title);
      if (
        catalog.status !== "candidates" ||
        !catalog.candidates.some(
          (c) =>
            c.projectId === old.projectId &&
            c.title === pin.title &&
            c.workspaceRoot === pin.projectRoot &&
            c.executionTargetId === owner.executionTargetId &&
            c.status === "available",
        )
      )
        return null;
      const project = {
        projectId: old.projectId,
        ...(old.worktreePath ? { worktreePath: old.worktreePath } : {}),
      };
      if (old.scope === "file") {
        const base = pin.base;
        if (
          !base ||
          !isDeepStrictEqual(base.owner, old.owner) ||
          base.revision !== old.revision ||
          base.canonicalRoot !== (old.worktreePath ?? pin.projectRoot)
        )
          return null;
        request = {
          ...project,
          file: {
            relative: destinationPaths(base.owner.platform).relative(
              base.canonicalRoot,
              entry.path,
            ),
            base: { ...base, owner, revision: owner.bindingRevision },
          },
        };
      } else request = project;
    } else request = { target, path: entry.path, scope: old.scope };
    const checked = yield* resolver.revalidate(request, expected);
    if (
      checked.status !== "resolved" ||
      !isDeepStrictEqual(checked.destination, expected) ||
      (yield* load) !== snapshot
    )
      return null;
    return { request, destination: expected } satisfies WorkspaceDestinationSelection;
  },
  Effect.orElseSucceed(() => null),
);
