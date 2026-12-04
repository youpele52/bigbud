import type { ProjectReadFilePreviewResult } from "@bigbud/contracts/workspace/project.ts";
import type { ProjectFileStatResult } from "@bigbud/contracts/workspace/projectReadPreview.ts";
import { ServiceMap } from "effect";

import type { WorkspaceFileRangeResult } from "./WorkspaceFileSystem.ts";

interface WorkspaceFileReadOwnerInput {
  readonly executionTargetId: string;
  readonly cwd: string;
  readonly relativePath: string;
  /** E4d: the raw path of a non-UTF-8 name (read only); `relativePath` is then empty. */
  readonly relativePathBytes?: Uint8Array | undefined;
}

/** Preview reads also carry the E4d request options. */
interface WorkspaceFilePreviewOwnerInput extends WorkspaceFileReadOwnerInput {
  readonly delivery?: "parts" | undefined;
  readonly encoding?: string | undefined;
}

/** Optional owner for direct SSH reads; an owner failure must not trigger a legacy read. */
export interface WorkspaceFileReadOwnerShape {
  readonly readFilePreview: (
    input: WorkspaceFilePreviewOwnerInput,
    /** Cancels a long (E4b chunked) read between parts and at the owner's waits. */
    signal?: AbortSignal,
  ) => Promise<Omit<ProjectReadFilePreviewResult, "relativePath">>;
  readonly readFileRange: (
    input: WorkspaceFileReadOwnerInput & { readonly offset: number; readonly maxBytes: number },
    signal?: AbortSignal,
  ) => Promise<Omit<WorkspaceFileRangeResult, "relativePath">>;
  /** E4d: the file's version for the "changed on disk" hint; `{}` when it is gone. */
  readonly statFile?: (
    input: WorkspaceFileReadOwnerInput,
    signal?: AbortSignal,
  ) => Promise<ProjectFileStatResult>;
}

export class WorkspaceFileReadOwner extends ServiceMap.Service<
  WorkspaceFileReadOwner,
  WorkspaceFileReadOwnerShape
>()("t3/workspace/Services/WorkspaceFileReadOwner") {}
