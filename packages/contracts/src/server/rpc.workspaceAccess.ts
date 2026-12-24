import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import {
  WorkspaceAccessGet,
  WorkspaceReferenceEntry,
  WorkspaceAccessSnapshot,
  WorkspaceAccessRevoke,
  WorkspaceAccessAnswer,
} from "../orchestration/orchestration.workspaceAccess";

export const WORKSPACE_ACCESS_METHODS = {
  get: "orchestration.workspaceAccess.get",
  subscribe: "orchestration.workspaceAccess.subscribe",
  revoke: "orchestration.workspaceAccess.revoke",
  answer: "orchestration.workspaceAccess.answer",
  catalog: "orchestration.workspaceAccess.catalog",
  selectProject: "orchestration.workspaceAccess.selectProject",
  selectPath: "orchestration.workspaceAccess.selectPath",
  isolation: "orchestration.workspaceAccess.isolation",
  selectIsolation: "orchestration.workspaceAccess.selectIsolation",
} as const;
export class WorkspaceAccessError extends Schema.TaggedError<WorkspaceAccessError>()(
  "WorkspaceAccessError",
  {
    message: Schema.String,
  },
) {}
export class WorkspaceAccessAuthority extends RpcMiddleware.Service<WorkspaceAccessAuthority>()(
  "bigbud/server/WorkspaceAccessAuthority",
  { error: WorkspaceAccessError },
) {}
type Result = Promise<WorkspaceAccessSnapshot | null>;

// A draft ID must match literally; never trim an incoming ID into another selection.
const workspaceDraft = Schema.Struct({
  threadId: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(512)).pipe(
    Schema.brand("ThreadId"),
  ),
});
export const WorkspaceIsolationProvider = Schema.Literals([
  "codex",
  "claudeAgent",
  "copilot",
  "pi",
]);
export type WorkspaceIsolationProvider = typeof WorkspaceIsolationProvider.Type;
export const WorkspaceIsolationGet = Schema.Struct({
  ...workspaceDraft.fields,
  // Older desktop clients selected only Codex and omit the provider.
  provider: Schema.optional(WorkspaceIsolationProvider),
});
export type WorkspaceIsolationGet = typeof WorkspaceIsolationGet.Type;
export const WorkspaceIsolationSelect = Schema.Struct({
  ...WorkspaceIsolationGet.fields,
  selected: Schema.Boolean,
});
export type WorkspaceIsolationSelect = typeof WorkspaceIsolationSelect.Type;
export const WorkspaceIsolationState = Schema.Struct({
  established: Schema.optional(Schema.Boolean),
  available: Schema.Boolean,
  provider: Schema.optional(WorkspaceIsolationProvider),
  selected: Schema.Boolean,
});
export type WorkspaceIsolationState = typeof WorkspaceIsolationState.Type;

export const WORKSPACE_CATALOG_LIMIT = 16;
const choiceId = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(128));
const label = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(255));
export const WorkspaceCatalogSearch = Schema.Struct({
  ...workspaceDraft.fields,
  query: Schema.String.check(Schema.isMaxLength(96)),
});
export type WorkspaceCatalogSearch = typeof WorkspaceCatalogSearch.Type;
const catalogPath = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(4096));
export const WorkspacePathSelect = Schema.Struct({
  ...workspaceDraft.fields,
  path: catalogPath,
  entryKind: Schema.Literals(["file", "directory"]),
  target: Schema.Union([
    Schema.Struct({ type: Schema.Literal("local") }),
    Schema.Struct({
      type: Schema.Literal("remote"),
      alias: Schema.Trimmed.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/)),
    }),
  ]),
});
export type WorkspacePathSelect = typeof WorkspacePathSelect.Type;
export const WorkspaceCatalogSelect = Schema.Struct({
  ...workspaceDraft.fields,
  choiceId,
  worktreePath: Schema.optional(catalogPath),
  relativeFile: Schema.optional(catalogPath),
});
export type WorkspaceCatalogSelect = typeof WorkspaceCatalogSelect.Type;
export const WorkspaceCatalogPage = Schema.Struct({
  ...workspaceDraft.fields,
  choices: Schema.Array(
    Schema.Struct({
      choiceId,
      name: label,
      hostLabel: label,
      path: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(4096)),
    }),
  ).check(Schema.isMaxLength(WORKSPACE_CATALOG_LIMIT)),
  truncated: Schema.Boolean,
});
export type WorkspaceCatalogPage = typeof WorkspaceCatalogPage.Type;
export const WorkspaceCatalogSelection = Schema.Struct({
  ...workspaceDraft.fields,
  entry: WorkspaceReferenceEntry,
});
export type WorkspaceCatalogSelection = typeof WorkspaceCatalogSelection.Type;

/** Optional capability of the authenticated local desktop owner. */
export interface WorkspaceAccessApi {
  get(input: WorkspaceAccessGet): Result;
  subscribe(input: WorkspaceAccessGet, invalidate: () => void): () => void;
  revoke(input: WorkspaceAccessRevoke): Result;
  answer(input: WorkspaceAccessAnswer): Result;
  catalog?(input: WorkspaceCatalogSearch): Promise<WorkspaceCatalogPage | null>;
  selectPath?(input: WorkspacePathSelect): Promise<WorkspaceCatalogSelection | null>;
  selectProject?(input: WorkspaceCatalogSelect): Promise<WorkspaceCatalogSelection | null>;
  isolation?(input: WorkspaceIsolationGet): Promise<WorkspaceIsolationState>;
  selectIsolation?(input: WorkspaceIsolationSelect): Promise<WorkspaceIsolationState>;
}

const result = { success: Schema.NullOr(WorkspaceAccessSnapshot), error: WorkspaceAccessError };
export const WorkspaceAccessRpcs = [
  Rpc.make(WORKSPACE_ACCESS_METHODS.catalog, {
    payload: WorkspaceCatalogSearch,
    success: Schema.NullOr(WorkspaceCatalogPage),
    error: WorkspaceAccessError,
  }).middleware(WorkspaceAccessAuthority),
  Rpc.make(WORKSPACE_ACCESS_METHODS.selectPath, {
    payload: WorkspacePathSelect,
    success: Schema.NullOr(WorkspaceCatalogSelection),
    error: WorkspaceAccessError,
  }).middleware(WorkspaceAccessAuthority),
  Rpc.make(WORKSPACE_ACCESS_METHODS.selectProject, {
    payload: WorkspaceCatalogSelect,
    success: Schema.NullOr(WorkspaceCatalogSelection),
    error: WorkspaceAccessError,
  }).middleware(WorkspaceAccessAuthority),
  Rpc.make(WORKSPACE_ACCESS_METHODS.isolation, {
    payload: WorkspaceIsolationGet,
    success: WorkspaceIsolationState,
    error: WorkspaceAccessError,
  }).middleware(WorkspaceAccessAuthority),
  Rpc.make(WORKSPACE_ACCESS_METHODS.selectIsolation, {
    payload: WorkspaceIsolationSelect,
    success: WorkspaceIsolationState,
    error: WorkspaceAccessError,
  }).middleware(WorkspaceAccessAuthority),
  Rpc.make(WORKSPACE_ACCESS_METHODS.get, { payload: WorkspaceAccessGet, ...result }).middleware(
    WorkspaceAccessAuthority,
  ),
  Rpc.make(WORKSPACE_ACCESS_METHODS.subscribe, {
    payload: WorkspaceAccessGet,
    success: WorkspaceAccessGet,
    error: WorkspaceAccessError,
    stream: true,
  }).middleware(WorkspaceAccessAuthority),
  Rpc.make(WORKSPACE_ACCESS_METHODS.revoke, {
    payload: WorkspaceAccessRevoke,
    ...result,
  }).middleware(WorkspaceAccessAuthority),
  Rpc.make(WORKSPACE_ACCESS_METHODS.answer, {
    payload: WorkspaceAccessAnswer,
    ...result,
  }).middleware(WorkspaceAccessAuthority),
] as const;
