import { Effect, FileSystem, Layer, Path } from "effect";

import { WorkspaceEntriesLive } from "../../workspace/Layers/WorkspaceEntries.ts";
import { WorkspaceFileSystemLive } from "../../workspace/Layers/WorkspaceFileSystem.ts";
import { WorkspacePathsLive } from "../../workspace/Layers/WorkspacePaths.ts";
import { WorkspaceEntries } from "../../workspace/Services/WorkspaceEntries.ts";
import { WorkspaceFileSystem } from "../../workspace/Services/WorkspaceFileSystem.ts";
import { WorkspacePaths } from "../../workspace/Services/WorkspacePaths.ts";
import { WorkspaceFiles, workspaceFilesFromExistingServices } from "../Services/WorkspaceFiles.ts";
import { WorkspaceRuntime } from "../Services/WorkspaceRuntime.ts";
import {
  RemoteWorkspaceRuntime,
  type WorkspaceRuntimeBackendShape,
} from "../Services/WorkspaceRuntime.ts";
import { LocalWorkspaceAgent } from "../Services/LocalWorkspaceAgent.ts";
import { WorkspaceSearch } from "../Services/WorkspaceSearch.ts";
import { WorkspaceWatch } from "../Services/WorkspaceWatch.ts";
import { isLocalExecutionTarget } from "../../executionTargets.ts";
import { makeLocalWorkspaceSearchLayer } from "../../remote-agent/localWorkspaceSearchLayer.ts";
import { makeLocalWorkspaceWatchLayer } from "../../remote-agent/localWorkspaceWatchLayer.ts";
import { LocalWorkspaceAgentLive } from "./LocalWorkspaceAgent.ts";
import { makeSystemWorkspaceTrash } from "../../workspace/Layers/WorkspaceTrash.ts";
import { unsupportedWorkspaceMutations } from "../Services/WorkspaceMutations.ts";
import { makeLocalWorkspaceMutations } from "./WorkspaceMutations.local.ts";

export function makeTargetAwareRuntime(input: {
  readonly local: WorkspaceRuntimeBackendShape;
  readonly remote?: WorkspaceRuntimeBackendShape;
  readonly useRemote?: (executionTargetId: string | undefined) => boolean;
}): WorkspaceRuntimeBackendShape {
  const backend = (executionTargetId: string | undefined) =>
    input.remote &&
    !isLocalExecutionTarget(executionTargetId) &&
    (input.useRemote?.(executionTargetId) ?? true)
      ? input.remote
      : input.local;
  return {
    files: {
      writeFile: (value) => backend(value.executionTargetId).files.writeFile(value),
      readFilePreview: (value) => backend(value.executionTargetId).files.readFilePreview(value),
      readFileRange: (value) => backend(value.executionTargetId).files.readFileRange(value),
      listDirectory: (value) => backend(value.executionTargetId).files.listDirectory(value),
      statFile: (value) =>
        backend(value.executionTargetId).files.statFile?.(value) ??
        Effect.succeed({ unsupported: true }),
    },
    search: {
      searchEntries: (value) => backend(value.executionTargetId).search.searchEntries(value),
      searchFileContents: (value) =>
        backend(value.executionTargetId).search.searchFileContents(value),
    },
    watch: {
      watchDirectory: (value) => backend(value.executionTargetId).watch.watchDirectory(value),
    },
    mutations: {
      entryActions: (value) =>
        (backend(value.executionTargetId).mutations ?? unsupportedWorkspaceMutations).entryActions(
          value,
        ),
      createDirectory: (value) =>
        (
          backend(value.executionTargetId).mutations ?? unsupportedWorkspaceMutations
        ).createDirectory(value),
      deleteEntry: (value) =>
        (backend(value.executionTargetId).mutations ?? unsupportedWorkspaceMutations).deleteEntry(
          value,
        ),
    },
  };
}

const workspaceEntriesForRuntimeLive = WorkspaceEntriesLive.pipe(Layer.provide(WorkspacePathsLive));
const workspaceFileSystemForRuntimeLive = WorkspaceFileSystemLive.pipe(
  Layer.provide(WorkspacePathsLive),
  Layer.provide(workspaceEntriesForRuntimeLive),
);
const workspaceFilesLive = Layer.effect(
  WorkspaceFiles,
  Effect.gen(function* () {
    const fileSystem = yield* WorkspaceFileSystem;
    const entries = yield* WorkspaceEntries;
    return workspaceFilesFromExistingServices({ fileSystem, entries });
  }),
).pipe(
  Layer.provide(workspaceFileSystemForRuntimeLive),
  Layer.provide(workspaceEntriesForRuntimeLive),
);
const makeWorkspaceRuntimeLive = (
  localWatchLayer: Layer.Layer<WorkspaceWatch, never, FileSystem.FileSystem | Path.Path>,
  workspaceSearchLive: Layer.Layer<WorkspaceSearch, never, FileSystem.FileSystem | Path.Path>,
  useRemote?: (executionTargetId: string | undefined) => boolean,
) =>
  Layer.effect(
    WorkspaceRuntime,
    Effect.gen(function* () {
      const files = yield* WorkspaceFiles;
      const search = yield* WorkspaceSearch;
      const watch = yield* WorkspaceWatch;
      const mutations = makeLocalWorkspaceMutations({
        workspacePaths: yield* WorkspacePaths,
        workspaceEntries: yield* WorkspaceEntries,
        trash: makeSystemWorkspaceTrash(),
      });
      const remote = yield* Effect.serviceOption(RemoteWorkspaceRuntime);
      return makeTargetAwareRuntime({
        local: { files, search, watch, mutations },
        ...(remote._tag === "Some" ? { remote: remote.value } : {}),
        ...(useRemote ? { useRemote } : {}),
      });
    }),
  ).pipe(
    Layer.provide(workspaceFilesLive),
    Layer.provide(workspaceSearchLive),
    Layer.provide(localWatchLayer),
    Layer.provide(workspaceEntriesForRuntimeLive),
    Layer.provide(WorkspacePathsLive),
  );

/**
 * Complete workspace runtime composition. Existing workspace services are
 * kept in the output so current callers and the new façade can coexist during
 * the migration. A remote backend is opt-in and only selected for remote
 * execution targets. Local watch and local content search share the one
 * `LocalWorkspaceAgent` (layers are memoized by reference within a build).
 */
export function makeWorkspaceRuntimeLayer(
  remoteLayer?: Layer.Layer<RemoteWorkspaceRuntime>,
  localWatchLayer: Layer.Layer<
    WorkspaceWatch,
    never,
    WorkspaceFileSystem | WorkspacePaths | LocalWorkspaceAgent
  > = makeLocalWorkspaceWatchLayer(),
  useRemote?: (executionTargetId: string | undefined) => boolean,
  localAgentLayer: Layer.Layer<LocalWorkspaceAgent> = LocalWorkspaceAgentLive,
) {
  const resolvedLocalWatchLayer = localWatchLayer.pipe(
    Layer.provide(workspaceFileSystemForRuntimeLive),
    Layer.provide(WorkspacePathsLive),
    Layer.provide(localAgentLayer),
  );
  const workspaceSearchLive = makeLocalWorkspaceSearchLayer().pipe(
    Layer.provide(workspaceFileSystemForRuntimeLive),
    Layer.provide(workspaceEntriesForRuntimeLive),
    Layer.provide(WorkspacePathsLive),
    Layer.provide(localAgentLayer),
  );
  const workspaceRuntimeLive = makeWorkspaceRuntimeLive(
    resolvedLocalWatchLayer,
    workspaceSearchLive,
    useRemote,
  );
  const runtime = remoteLayer
    ? workspaceRuntimeLive.pipe(Layer.provide(remoteLayer))
    : workspaceRuntimeLive;
  return Layer.mergeAll(
    WorkspacePathsLive,
    workspaceEntriesForRuntimeLive,
    workspaceFileSystemForRuntimeLive,
    workspaceFilesLive,
    workspaceSearchLive,
    resolvedLocalWatchLayer,
    localAgentLayer,
    runtime,
  );
}

export const WorkspaceRuntimeLayerLive = makeWorkspaceRuntimeLayer();
