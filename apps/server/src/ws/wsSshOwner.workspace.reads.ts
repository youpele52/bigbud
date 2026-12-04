/**
 * Owner-routed file reads for `ssh:` Direct SSH targets: previews (with the binding's save
 * capability), ranges, and the E4d stat for the "changed on disk" hint. A non-UTF-8 entry
 * (E4d, `nameEscaped`) is addressed by its raw bytes and always opens read only.
 *
 * @module wsSshOwner.workspace.reads
 */
import * as Effect from "effect/Effect";

import type { ProjectFileStatInput } from "@bigbud/contracts/workspace/projectReadPreview.ts";

import { markBackgroundSignal } from "../ssh/sshOwnerBackground.ts";
import { workspaceReadsForSshOwnerClient } from "../ssh/sshOwnerClient.workspace.ts";
import { readOnlyFileEdit } from "../workspace-runtime/fileEditCapability.ts";
import type { WorkspaceFilesShape } from "../workspace-runtime/Services/WorkspaceFiles.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import type { WorkspaceFileReadOwnerShape } from "../workspace/Services/WorkspaceFileReadOwner.ts";
import { WorkspaceFileSystemError } from "../workspace/Services/WorkspaceFileSystem.ts";
import type { WorkspacePathOutsideRootError } from "../workspace/Services/WorkspacePaths.ts";
import { ESCAPED_NAME_REFUSED, entryPathBytes } from "../workspace/WorkspaceEntryNameEscape.ts";
import { isWsSshOwnerWorkspaceTarget } from "./wsSshOwner.workspace.create.ts";
import { guardedPatchSupported, guardedPreview } from "./wsSshOwner.workspace.guarded.ts";
import type {
  SshOwnerWorkspaceBinding,
  SshOwnerWorkspaceBindingFor,
} from "./wsSshOwner.workspace.ts";

type FileInput = {
  readonly cwd: string;
  readonly executionTargetId?: string | undefined;
  readonly relativePath: string;
  readonly nameEscaped?: boolean | undefined;
};
type OwnerFileInput = Parameters<WorkspaceFileReadOwnerShape["readFilePreview"]>[0];
type ResolvePath = (
  relativePath: string,
  binding: SshOwnerWorkspaceBinding,
) => Effect.Effect<{ readonly relativePath: string }, WorkspacePathOutsideRootError>;

/** Why a byte-path preview shows no editable text; anything else becomes `nameNotUtf8`. */
const KEEP_REASONS: ReadonlySet<string> = new Set([
  "binary",
  "tooLarge",
  "encodingUnknown",
  "encodingInvalid",
  "fileChanging",
]);

const errorDetail = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const fileError = (input: FileInput, operation: string, detail: string, cause?: unknown) =>
  new WorkspaceFileSystemError({
    cwd: input.cwd,
    operation,
    detail,
    relativePath: input.relativePath,
    ...(cause === undefined ? { retryable: false } : { cause }),
  });

export function makeOwnerFileReads(input: {
  readonly runtime: WorkspaceRuntimeShape;
  readonly bindingFor: SshOwnerWorkspaceBindingFor;
  readonly resolvePath: ResolvePath;
}): Pick<WorkspaceFilesShape, "readFilePreview" | "readFileRange" | "statFile"> {
  const { runtime, bindingFor, resolvePath } = input;

  /** The owner's path operands: a resolved text path, or the raw bytes of an escaped name. */
  const ownerPath = (file: FileInput, binding: SshOwnerWorkspaceBinding, operation: string) => {
    if (!file.nameEscaped)
      return resolvePath(file.relativePath, binding).pipe(
        Effect.map(({ relativePath }) => ({ relativePath, relativePathBytes: undefined })),
      );
    const bytes = entryPathBytes(file.relativePath);
    return bytes
      ? Effect.succeed({ relativePath: "", relativePathBytes: bytes })
      : Effect.fail(fileError(file, operation, ESCAPED_NAME_REFUSED));
  };

  const readFile = <A>(
    file: FileInput,
    operation: string,
    read: (
      files: WorkspaceFileReadOwnerShape,
      request: OwnerFileInput,
      signal: AbortSignal,
    ) => Promise<A>,
    options: { readonly background?: boolean } = {},
  ) =>
    Effect.gen(function* () {
      const binding = bindingFor(file);
      if (typeof binding === "string") return yield* fileError(file, operation, binding);
      const { relativePath, relativePathBytes } = yield* ownerPath(file, binding, operation);
      const result = yield* Effect.tryPromise({
        // The caller's interruption reaches the target's connection waits and each request; a
        // background poll never takes the target's sign-in prompt.
        try: (signal) => {
          const marked = options.background ? markBackgroundSignal(signal) : signal;
          return binding.withOwner(
            binding.targetId,
            (owner) =>
              read(
                workspaceReadsForSshOwnerClient(owner),
                {
                  cwd: binding.workspaceRoot,
                  executionTargetId: binding.targetId,
                  relativePath,
                  ...(relativePathBytes ? { relativePathBytes } : {}),
                },
                marked,
              ),
            marked,
          );
        },
        catch: (cause) => fileError(file, operation, errorDetail(cause), cause),
      });
      return { ...result, relativePath: relativePathBytes ? file.relativePath : relativePath };
    });

  // The guarded-write capability of the binding that served this exact request.
  const guardedWriteFor = (file: FileInput) => {
    const binding = bindingFor(file);
    return typeof binding === "string" ? undefined : binding.guardedWrite;
  };

  return {
    readFilePreview: (file) =>
      isWsSshOwnerWorkspaceTarget(file.executionTargetId)
        ? readFile(file, "workspaceFileSystem.readFilePreviewRemote", (files, request, signal) =>
            files.readFilePreview(
              {
                ...request,
                ...(file.delivery ? { delivery: file.delivery } : {}),
                ...(file.encoding ? { encoding: file.encoding } : {}),
              },
              signal,
            ),
          ).pipe(
            Effect.flatMap((preview) => {
              // E4d: a non-UTF-8 name is never saved (it has no text path to write to).
              if (file.nameEscaped)
                return Effect.succeed(
                  preview.edit?.reason !== undefined && KEEP_REASONS.has(preview.edit.reason)
                    ? preview
                    : { ...preview, edit: readOnlyFileEdit("nameNotUtf8") },
                );
              const guarded = guardedWriteFor(file);
              return Effect.promise(() => guardedPatchSupported(guarded)).pipe(
                Effect.map((supported) => guardedPreview(preview, guarded, supported)),
              );
            }),
          )
        : runtime.files.readFilePreview(file),
    readFileRange: (file) =>
      isWsSshOwnerWorkspaceTarget(file.executionTargetId)
        ? readFile(file, "workspaceFileSystem.readFileRangeRemote", (files, request, signal) =>
            files.readFileRange(
              {
                ...request,
                offset: Math.max(0, Math.floor(file.offset)),
                maxBytes: Math.min(512 * 1024, Math.max(0, Math.floor(file.maxBytes))),
              },
              signal,
            ),
          )
        : runtime.files.readFileRange(file),
    statFile: (file: ProjectFileStatInput) =>
      isWsSshOwnerWorkspaceTarget(file.executionTargetId)
        ? readFile(
            file,
            "workspaceFileSystem.statFileRemote",
            async (files, request, signal) =>
              files.statFile ? files.statFile(request, signal) : { unsupported: true },
            { background: true },
          ).pipe(Effect.map(({ relativePath: _path, ...stat }) => stat))
        : (runtime.files.statFile?.(file) ?? Effect.succeed({ unsupported: true })),
  };
}
