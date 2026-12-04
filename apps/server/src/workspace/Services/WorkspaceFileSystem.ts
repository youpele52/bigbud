/**
 * WorkspaceFileSystem - Effect service contract for workspace file mutations.
 *
 * Owns workspace-root-relative file write operations and their associated
 * safety checks and cache invalidation hooks.
 *
 * @module WorkspaceFileSystem
 */
import { Schema, ServiceMap } from "effect";
import type { Effect, Stream } from "effect";

import type {
  ProjectDirectoryWatchEvent,
  ProjectDirectoryWatchInput,
  ProjectReadFilePreviewInput,
  ProjectReadFilePreviewResult,
  ProjectSearchFileContentsInput,
  ProjectSearchFileContentsResult,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "@bigbud/contracts";
import { WorkspacePathOutsideRootError } from "./WorkspacePaths.ts";
import { ProjectWriteFileDisposition } from "@bigbud/contracts/workspace/project.ts";
import { ProjectWriteFileRefusal } from "@bigbud/contracts/workspace/projectWritePatch.ts";

export class WorkspaceFileSystemError extends Schema.TaggedErrorClass<WorkspaceFileSystemError>()(
  "WorkspaceFileSystemError",
  {
    cwd: Schema.String,
    relativePath: Schema.optional(Schema.String),
    operation: Schema.String,
    detail: Schema.String,
    retryable: Schema.optional(Schema.Boolean),
    writeDisposition: Schema.optional(ProjectWriteFileDisposition),
    /** A guarded write found different bytes on disk and wrote nothing. */
    conflict: Schema.optional(Schema.Boolean),
    /** SHA-256 on disk at conflict time; absent when the file is missing. */
    currentSha256: Schema.optional(Schema.String),
    /** E4c: the host refused the save before writing anything, and why. */
    refusal: Schema.optional(ProjectWriteFileRefusal),
    cause: Schema.optional(Schema.Defect),
  },
) {}

/** Operation and detail of a create-only write that found the file already present. */
export const WORKSPACE_WRITE_CREATE_ONLY_OPERATION = "workspaceFileSystem.writeFileCreateOnly";
export const WORKSPACE_FILE_ALREADY_EXISTS = "Workspace file already exists.";

export interface WorkspaceFileRangeInput {
  readonly executionTargetId?: string | undefined;
  readonly cwd: string;
  readonly relativePath: string;
  readonly offset: number;
  readonly maxBytes: number;
}

export interface WorkspaceFileRangeResult {
  readonly relativePath: string;
  readonly bytes: Uint8Array;
  readonly sizeBytes: number;
  readonly truncated: boolean;
}

/**
 * WorkspaceFileSystemShape - Service API for workspace-relative file operations.
 */
export interface WorkspaceFileSystemShape {
  /**
   * Read a bounded, text-only preview of a file relative to the workspace root.
   */
  readonly readFilePreview: (
    input: ProjectReadFilePreviewInput,
  ) => Effect.Effect<
    ProjectReadFilePreviewResult,
    WorkspaceFileSystemError | WorkspacePathOutsideRootError
  >;

  /**
   * Read a bounded byte range from a workspace-relative file.
   */
  readonly readFileRange: (
    input: WorkspaceFileRangeInput,
  ) => Effect.Effect<
    WorkspaceFileRangeResult,
    WorkspaceFileSystemError | WorkspacePathOutsideRootError
  >;

  /**
   * Search text file contents relative to the workspace root.
   */
  readonly searchFileContents: (
    input: ProjectSearchFileContentsInput,
  ) => Effect.Effect<
    ProjectSearchFileContentsResult,
    WorkspaceFileSystemError | WorkspacePathOutsideRootError
  >;

  /**
   * Write a file relative to the workspace root.
   *
   * Creates parent directories as needed and rejects paths that escape the
   * workspace root. `createOnly` creates exclusively and never overwrites.
   */
  readonly writeFile: (
    input: ProjectWriteFileInput,
  ) => Effect.Effect<
    ProjectWriteFileResult,
    WorkspaceFileSystemError | WorkspacePathOutsideRootError
  >;

  /**
   * Watch a directory relative to the workspace root and emit invalidation events.
   */
  readonly watchDirectory: (
    input: ProjectDirectoryWatchInput,
  ) => Effect.Effect<
    Stream.Stream<ProjectDirectoryWatchEvent, WorkspaceFileSystemError>,
    WorkspaceFileSystemError | WorkspacePathOutsideRootError
  >;
}

/**
 * WorkspaceFileSystem - Service tag for workspace file operations.
 */
export class WorkspaceFileSystem extends ServiceMap.Service<
  WorkspaceFileSystem,
  WorkspaceFileSystemShape
>()("t3/workspace/Services/WorkspaceFileSystem") {}
