import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { LOCAL_EXECUTION_TARGET_ID, type ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  STARTUP_PROJECT_CATALOG_MAX_LIMIT,
  type ProjectCatalogCursor,
  type ProjectSummary,
} from "@bigbud/contracts/orchestration/orchestration.catalog.ts";
import {
  WorkspaceDestination,
  WorkspaceDestinationMetadata,
  WorkspaceDestinationOwner,
  type WorkspaceDestinationCandidate,
  type WorkspaceDestinationResult,
  type WorkspaceDestinationScope,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { Context, Effect, Layer, Option, Schema } from "effect";
import {
  ProjectionCatalogQuery,
  type ProjectionCatalogQueryShape,
} from "../orchestration/Services/ProjectionCatalogQuery.ts";
import {
  ProjectionProjectRepository,
  type ProjectionProjectRepositoryShape,
} from "../persistence/Services/ProjectionProjects.ts";
import {
  inspectLocalDestination,
  type WorkspaceDestinationInspector,
} from "./WorkspaceDestination.local.ts";
import {
  destinationPath,
  matchesDestinationPath,
  isWorkspaceDestinationEntry,
} from "./WorkspaceDestination.paths.ts";
import { posix, win32 } from "node:path";

import {
  makeDestinationReferenceResolvers,
  type WorkspaceDestinationLookups,
} from "./WorkspaceDestination.references.ts";

import type { WorkspaceReaderConnection } from "./WorkspaceAgentReader.ts";

type Failure = "unavailable" | "offline" | "untrusted";
type RemoteSelector = { readonly alias: string } | { readonly executionTargetId: string };
export type WorkspaceDestinationRequest =
  | {
      readonly projectId: ProjectId;
      readonly worktreePath?: string;
      readonly hostAlias?: string;
      readonly file?: { readonly relative: string; readonly base: WorkspaceDestination };
    }
  | {
      readonly target: RemoteSelector;
      readonly path: string;
      readonly scope: WorkspaceDestinationScope;
    };

export interface WorkspaceDestinationOwners extends WorkspaceDestinationLookups {
  readonly local: WorkspaceDestinationOwner | null;
  readonly verifyBackend?: () => Effect.Effect<void, Failure>;
  readonly publicationStatus?: (
    proof: import("./WorkspacePublication.ts").PublicationProof,
  ) => Effect.Effect<import("./WorkspaceOwner.receipt.ts").WorkspacePublicationStatus, Failure>;
  readonly currentRemote?: (executionTargetId: string) => WorkspaceReaderConnection | undefined;
  readonly remoteCandidate?: (target: string) => Effect.Effect<"available", Failure>;
  /** Saved, verified bindings only. Return all exact matches (up to two); never connect. */
  readonly lookupRemote: (
    selector: RemoteSelector,
  ) => Effect.Effect<readonly WorkspaceDestinationOwner[], Failure>;
  /** Authenticated owner metadata only; no shell, provisioning or local fallback. */
  readonly inspectRemote: WorkspaceDestinationInspector;
}

interface Dependencies extends WorkspaceDestinationOwners {
  readonly catalog: Pick<
    ProjectionCatalogQueryShape,
    "getStartupProjectCatalog" | "getProjectWorktreePaths"
  >;
  readonly projects: Pick<ProjectionProjectRepositoryShape, "getById">;
}

const unavailable = Effect.fail("unavailable" as const);
const failed = (status: Failure) => ({ status });

export function makeWorkspaceDestinationResolver({
  local,
  verifyBackend,
  publicationStatus,
  currentRemote = (_target: string): WorkspaceReaderConnection | undefined => undefined,
  remoteCandidate,
  lookupRemote,
  inspectRemote,
  catalog,
  projects,
  ...lookups
}: Dependencies) {
  const ownerFor = Effect.fn("WorkspaceDestinationResolver.ownerFor")(function* (
    target: RemoteSelector,
  ) {
    if (!local) return yield* unavailable;
    if ("executionTargetId" in target && target.executionTargetId === LOCAL_EXECUTION_TARGET_ID) {
      if (
        "alias" in target ||
        !Schema.is(WorkspaceDestinationOwner)(local) ||
        local.executionTargetId !== LOCAL_EXECUTION_TARGET_ID ||
        local.platform !== process.platform
      )
        return yield* unavailable;
      return local;
    }
    const key = "alias" in target ? target.alias : target.executionTargetId;
    if (
      !key ||
      key.trim() !== key ||
      key.length > 512 ||
      ("alias" in target && "executionTargetId" in target)
    )
      return yield* unavailable;
    const matches = yield* lookupRemote(target);
    const owner = matches[0];
    if (
      matches.length !== 1 ||
      !Schema.is(WorkspaceDestinationOwner)(owner) ||
      owner.executionTargetId === LOCAL_EXECUTION_TARGET_ID ||
      owner.backendId !== local.backendId ||
      ("executionTargetId" in target && target.executionTargetId !== owner.executionTargetId)
    )
      return yield* unavailable;
    return owner;
  });

  const candidate = Effect.fn("WorkspaceDestinationResolver.candidate")(function* (
    project: ProjectSummary,
  ) {
    const {
      id: projectId,
      title,
      workspaceExecutionTargetId: executionTargetId,
      workspaceRoot,
    } = project;
    const status =
      !workspaceRoot || project.deletingAt
        ? "unavailable"
        : remoteCandidate && executionTargetId !== LOCAL_EXECUTION_TARGET_ID
          ? yield* remoteCandidate(executionTargetId).pipe(
              Effect.match({
                onFailure: (failure) => failure,
                onSuccess: (available) => available,
              }),
            )
          : yield* ownerFor({ executionTargetId }).pipe(
              Effect.match({
                onFailure: (failure) => failure,
                onSuccess: (owner) =>
                  destinationPath(workspaceRoot, owner.platform)
                    ? ("available" as const)
                    : ("unavailable" as const),
              }),
            );
    return Object.freeze({ projectId, title, executionTargetId, workspaceRoot, status });
  });

  // One bounded, sequence-consistent snapshot. A truncated page is never an implicit all-project set.
  const search = Effect.fn("WorkspaceDestinationResolver.search")(
    function* (text: string) {
      if (verifyBackend) yield* verifyBackend();
      const query = text.trim();
      if (query.length > 256) return yield* unavailable;
      const candidates: WorkspaceDestinationCandidate[] = [];
      let sequence: number | undefined;
      let truncated = false;
      for (const scope of ["local", "remote"] as const) {
        let cursor: ProjectCatalogCursor | undefined;
        for (let page = 0; page < 5; page++) {
          const result = yield* catalog
            .getStartupProjectCatalog({
              scope,
              limit: STARTUP_PROJECT_CATALOG_MAX_LIMIT,
              ...(query ? { query } : {}),
              ...(cursor ? { cursor } : {}),
            })
            .pipe(Effect.mapError(() => "unavailable" as const));
          sequence ??= result.projectionSequence;
          if (sequence !== result.projectionSequence) return yield* unavailable;
          candidates.push(
            ...(yield* Effect.forEach(result.projects, candidate, { concurrency: 4 })),
          );
          if (!result.remainingCount) break;
          cursor = result.nextCursor;
          if (!cursor || page === 4) {
            truncated = true;
            break;
          }
        }
      }
      return { status: "candidates" as const, candidates: Object.freeze(candidates), truncated };
    },
    Effect.catch((status) => Effect.succeed(failed(status))),
  );

  const discover = Effect.fn("WorkspaceDestinationResolver.discover")(function* (
    request: WorkspaceDestinationRequest,
    previous?: WorkspaceDestination,
  ) {
    if (verifyBackend) yield* verifyBackend();
    let target: RemoteSelector;
    let raw: string;
    let scope: WorkspaceDestinationScope;
    if ("projectId" in request) {
      if ("target" in request || "path" in request || "scope" in request) return yield* unavailable;
      const { projectId, worktreePath } = request;
      const project = yield* projects
        .getById({ projectId })
        .pipe(Effect.mapError(() => "unavailable" as const));
      if (
        Option.isNone(project) ||
        project.value.projectId !== projectId ||
        project.value.deletedAt ||
        project.value.deletingAt ||
        !project.value.workspaceRoot
      )
        return yield* unavailable;
      target = { executionTargetId: project.value.workspaceExecutionTargetId };
      raw = project.value.workspaceRoot;
      scope = "subtree";
      if (worktreePath !== undefined) {
        const paths = yield* catalog
          .getProjectWorktreePaths({ projectId })
          .pipe(Effect.mapError(() => "unavailable" as const));
        if (paths.projectId !== projectId || !paths.worktreePaths.includes(worktreePath))
          return yield* unavailable;
        raw = worktreePath;
      }
    } else {
      ({ target, path: raw, scope } = request);
    }
    const {
      backendId,
      executionTargetId,
      hostIdentity,
      accountIdentity,
      platform,
      bindingRevision,
    } = yield* ownerFor(target);
    const owner = Object.freeze({
      backendId,
      executionTargetId,
      hostIdentity,
      accountIdentity,
      platform,
      bindingRevision,
    });
    if ("projectId" in request && request.hostAlias !== undefined) {
      const expected = yield* ownerFor({ alias: request.hostAlias });
      if (
        expected.backendId !== backendId ||
        expected.hostIdentity !== hostIdentity ||
        expected.accountIdentity !== accountIdentity ||
        expected.platform !== platform
      )
        return yield* unavailable;
    }
    if ("projectId" in request && request.file) {
      const { relative, base } = request.file;
      if (
        !relative ||
        base.scope !== "subtree" ||
        base.suffix.length ||
        base.projectId !== request.projectId ||
        base.worktreePath !== request.worktreePath ||
        !isDeepStrictEqual(owner, base.owner) ||
        destinationPath(raw, owner.platform) !== base.canonicalRoot ||
        !isWorkspaceDestinationEntry(base, relative)
      )
        return yield* unavailable;
      const checkOwner =
        executionTargetId === LOCAL_EXECUTION_TARGET_ID ? inspectLocalDestination : inspectRemote;
      const root = yield* checkOwner({ owner, path: base.canonicalRoot, scope: "subtree" });
      if (
        root.rootIdentity !== base.rootIdentity ||
        root.leafIdentity !== base.leafIdentity ||
        !isDeepStrictEqual(root.owner, owner)
      )
        return yield* unavailable;
      raw = (owner.platform === "win32" ? win32 : posix).join(base.canonicalRoot, relative);
      scope = "file";
    }
    const path = destinationPath(raw, owner.platform);
    if (!path || (scope === "file" && /[\\/]$/.test(raw))) return yield* unavailable;
    // A changed alias or project must not send the old request to a different owner or root.
    if (
      previous &&
      (!isDeepStrictEqual(previous.owner, owner) ||
        previous.scope !== scope ||
        !matchesDestinationPath(previous, path))
    )
      return yield* unavailable;
    const inspect =
      owner.executionTargetId === LOCAL_EXECUTION_TARGET_ID
        ? inspectLocalDestination
        : inspectRemote;
    const data = yield* inspect({ owner, path, scope });
    if (verifyBackend) yield* verifyBackend();
    if (
      !Schema.is(WorkspaceDestinationMetadata)(data) ||
      !isDeepStrictEqual(owner, data.owner) ||
      data.scope !== scope ||
      !matchesDestinationPath(data, path) ||
      ("projectId" in request && !request.file && data.leafIdentity === null)
    )
      return yield* unavailable;
    return {
      owner,
      scope,
      revision: owner.bindingRevision,
      canonicalRoot: data.canonicalRoot,
      rootIdentity: data.rootIdentity,
      leafIdentity: data.leafIdentity,
      suffix: Object.freeze([...data.suffix]),
      ...("projectId" in request
        ? {
            projectId: request.projectId,
            ...(request.worktreePath ? { worktreePath: request.worktreePath } : {}),
          }
        : {}),
    };
  });

  const resolve = (
    request: WorkspaceDestinationRequest,
  ): Effect.Effect<WorkspaceDestinationResult> =>
    discover(request).pipe(
      Effect.match({
        onFailure: failed,
        onSuccess: (binding) => ({
          status: "resolved" as const,
          destination: Object.freeze({
            ...binding,
            id: WorkspaceDestination.fields.id.make(randomUUID()),
          }),
        }),
      }),
    );
  // Only accept a server-held snapshot. Re-resolve the original selector to catch alias changes too.
  const revalidate = (
    request: WorkspaceDestinationRequest,
    previous: WorkspaceDestination,
  ): Effect.Effect<WorkspaceDestinationResult> =>
    discover(request, previous).pipe(
      Effect.match({
        onFailure: failed,
        onSuccess: (binding) =>
          isDeepStrictEqual({ ...binding, id: previous.id }, previous)
            ? { status: "resolved" as const, destination: previous }
            : failed("unavailable"),
      }),
    );
  const references = makeDestinationReferenceResolvers({
    hostTarget: (alias) => Effect.map(ownerFor({ alias }), (o) => o.executionTargetId),
    ...lookups,
    search,
    resolve,
    revalidate,
  });
  return {
    localOwner: local,
    publicationStatus,
    currentRemote,
    resolveOwner: (target: RemoteSelector) =>
      verifyBackend ? Effect.andThen(verifyBackend(), () => ownerFor(target)) : ownerFor(target),
    search,
    resolve,
    revalidate,
    ...references,
  };
}

export class WorkspaceDestinationResolver extends Context.Service<
  WorkspaceDestinationResolver,
  ReturnType<typeof makeWorkspaceDestinationResolver>
>()("@bigbud/server/workspace-access/WorkspaceDestinationResolver") {}

export function makeWorkspaceDestinationResolverLayer(owners: WorkspaceDestinationOwners) {
  return Layer.effect(
    WorkspaceDestinationResolver,
    Effect.gen(function* () {
      return makeWorkspaceDestinationResolver({
        ...owners,
        catalog: yield* ProjectionCatalogQuery,
        projects: yield* ProjectionProjectRepository,
      });
    }),
  );
}
