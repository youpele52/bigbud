/**
 * Aggregate workspace runtime façade.
 *
 * Callers should depend on the smallest capability (`files` or `search`) they
 * need. The façade exists to make backend selection a single composition
 * concern for server surfaces.
 */
import { Context } from "effect";

import type { WorkspaceFilesShape } from "./WorkspaceFiles.ts";
import type { WorkspaceMutationsShape } from "./WorkspaceMutations.ts";
import type { WorkspaceSearchShape } from "./WorkspaceSearch.ts";
import type { WorkspaceWatchShape } from "./WorkspaceWatch.ts";

export interface WorkspaceRuntimeBackendShape {
  readonly files: WorkspaceFilesShape;
  readonly search: WorkspaceSearchShape;
  readonly watch: WorkspaceWatchShape;
  /** Files create-folder/delete; absent on backends that cannot perform them (refused). */
  readonly mutations?: WorkspaceMutationsShape | undefined;
}

export type WorkspaceRuntimeShape = WorkspaceRuntimeBackendShape;

export class WorkspaceRuntime extends Context.Service<WorkspaceRuntime, WorkspaceRuntimeShape>()(
  "bigbud/workspace-runtime/Services/WorkspaceRuntime",
) {}

export class RemoteWorkspaceRuntime extends Context.Service<
  RemoteWorkspaceRuntime,
  WorkspaceRuntimeBackendShape
>()("bigbud/workspace-runtime/Services/RemoteWorkspaceRuntime") {}
