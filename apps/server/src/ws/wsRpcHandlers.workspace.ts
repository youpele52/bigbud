import { Effect, Schema, Stream } from "effect";
import {
  ProjectDirectoryWatchError,
  ProjectListDirectoryError,
  ProjectReadFilePreviewError,
  ProjectSearchFileContentsError,
  ProjectSearchEntriesError,
  ProjectWriteFileError,
} from "@bigbud/contracts/workspace/project.ts";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import type { ProjectWriteFileUploadInput } from "@bigbud/contracts/workspace/projectWritePatch.ts";
import type {
  ProjectFileStatInput,
  ProjectReadFilePreviewPartInput,
} from "@bigbud/contracts/workspace/projectReadPreview.ts";

import { issueWorkspacePreviewGrant } from "./workspacePreviewGrant.ts";
import { observeRpcEffect, observeRpcStreamEffect } from "../observability/RpcInstrumentation";
import {
  WORKSPACE_FILE_ALREADY_EXISTS,
  WORKSPACE_WRITE_CREATE_ONLY_OPERATION,
  WorkspaceFileSystemError,
} from "../workspace/Services/WorkspaceFileSystem";
import { WorkspacePathOutsideRootError } from "../workspace/Services/WorkspacePaths";
import { readPatchProgress } from "../workspace/WorkspaceFilePatch.progress.ts";
import { writePatchAware } from "./wsRpcHandlers.workspace.patch.ts";
import { patchConnection, receiveUploadPart } from "./wsRpcHandlers.workspace.upload.ts";
import {
  bindPreviewToConnection,
  readPreviewPart,
  statFile,
} from "./wsRpcHandlers.workspace.readPreview.ts";
import type { WsRpcContext } from "./wsRpcContext";
import { makeWorkspaceEntryWsRpcHandlers } from "./wsRpcHandlers.workspace.entries";
import type { WsRpcCallOptions } from "./wsRpcCallOptions.ts";

export function projectWriteFileError(
  cause: WorkspaceFileSystemError | WorkspacePathOutsideRootError,
): ProjectWriteFileError {
  // Backends mark guarded-write conflicts explicitly; messages are not parsed.
  const conflict = Schema.is(WorkspaceFileSystemError)(cause) && cause.conflict === true;
  const currentSha256 =
    conflict && Schema.is(WorkspaceFileSystemError)(cause) ? cause.currentSha256 : undefined;
  const alreadyExists =
    Schema.is(WorkspaceFileSystemError)(cause) &&
    cause.operation === WORKSPACE_WRITE_CREATE_ONLY_OPERATION &&
    cause.detail === WORKSPACE_FILE_ALREADY_EXISTS;
  const refusal = Schema.is(WorkspaceFileSystemError)(cause) ? cause.refusal : undefined;
  const message = Schema.is(WorkspacePathOutsideRootError)(cause)
    ? "Workspace file path must stay within the project root."
    : conflict
      ? "Workspace file changed since it was read."
      : alreadyExists
        ? WORKSPACE_FILE_ALREADY_EXISTS
        : refusal
          ? cause.detail
          : "Failed to write workspace file";
  return new ProjectWriteFileError({
    message,
    ...(refusal ? { refusal } : {}),
    ...(conflict ? { conflict: true } : {}),
    ...(currentSha256 ? { currentSha256 } : {}),
    ...(alreadyExists ? { alreadyExists: true } : {}),
    writeDisposition: Schema.is(WorkspacePathOutsideRootError)(cause)
      ? "not-dispatched"
      : cause.writeDisposition,
    cause,
  });
}

export function makeWorkspaceWsRpcHandlers(
  context: WsRpcContext,
  toProjectDirectoryWatchError: (cause: any) => ProjectDirectoryWatchError,
) {
  return {
    ...makeWorkspaceEntryWsRpcHandlers(context.workspaceMutations),
    [WS_METHODS.projectsSearchEntries]: (
      input: Parameters<WsRpcContext["workspaceRuntime"]["search"]["searchEntries"]>[0],
    ) =>
      observeRpcEffect(
        WS_METHODS.projectsSearchEntries,
        context.workspaceRuntime.search.searchEntries(input).pipe(
          Effect.mapError(
            (cause) =>
              new ProjectSearchEntriesError({
                message: `Failed to search workspace entries: ${cause.detail}`,
                cause,
              }),
          ),
        ),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsSearchFileContents]: (
      input: Parameters<WsRpcContext["workspaceRuntime"]["search"]["searchFileContents"]>[0],
    ) =>
      observeRpcEffect(
        WS_METHODS.projectsSearchFileContents,
        context.workspaceRuntime.search.searchFileContents(input).pipe(
          Effect.mapError((cause) => {
            const message = Schema.is(WorkspacePathOutsideRootError)(cause)
              ? "Workspace file path must stay within the project root."
              : `Failed to search workspace file contents: ${cause.detail}`;
            return new ProjectSearchFileContentsError({ message, cause });
          }),
        ),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsListDirectory]: (
      input: Parameters<WsRpcContext["workspaceRuntime"]["files"]["listDirectory"]>[0],
    ) =>
      observeRpcEffect(
        WS_METHODS.projectsListDirectory,
        context.workspaceRuntime.files.listDirectory(input).pipe(
          Effect.mapError(
            (cause) =>
              new ProjectListDirectoryError({
                message: `Failed to list workspace directory: ${cause.detail}`,
                cause,
              }),
          ),
        ),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.subscribeProjectDirectoryChanges]: (
      input: Parameters<WsRpcContext["workspaceRuntime"]["watch"]["watchDirectory"]>[0],
    ) =>
      observeRpcStreamEffect(
        WS_METHODS.subscribeProjectDirectoryChanges,
        context.workspaceRuntime.watch.watchDirectory(input).pipe(
          Effect.map((stream) =>
            stream.pipe(
              Stream.mapError(
                (cause) =>
                  new ProjectDirectoryWatchError({
                    message: `Failed to watch workspace directory: ${
                      Schema.is(WorkspaceFileSystemError)(cause)
                        ? cause.detail
                        : "Workspace directory path is outside the project root."
                    }`,
                    retryable: Schema.is(WorkspaceFileSystemError)(cause)
                      ? cause.retryable !== false
                      : false,
                    cause,
                  }),
              ),
            ),
          ),
          Effect.mapError(toProjectDirectoryWatchError),
        ),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsReadFilePreview]: (
      input: Parameters<WsRpcContext["workspaceRuntime"]["files"]["readFilePreview"]>[0],
      options?: WsRpcCallOptions,
    ) =>
      observeRpcEffect(
        WS_METHODS.projectsReadFilePreview,
        context.workspaceRuntime.files.readFilePreview(input).pipe(
          // E4d: a text held for parts belongs to this connection only.
          Effect.map((result) =>
            bindPreviewToConnection(result, patchConnection(options?.client.id)),
          ),
          Effect.mapError((cause) => {
            const message = Schema.is(WorkspacePathOutsideRootError)(cause)
              ? "Workspace file path must stay within the project root."
              : `Failed to read workspace file preview: ${cause.detail}`;
            return new ProjectReadFilePreviewError({ message, cause });
          }),
        ),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsReadFilePreviewPart]: (
      input: ProjectReadFilePreviewPartInput,
      options?: WsRpcCallOptions,
    ) =>
      observeRpcEffect(
        WS_METHODS.projectsReadFilePreviewPart,
        readPreviewPart(input, patchConnection(options?.client.id)),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsAuthorizeFilePreview]: (input: ProjectFileStatInput) =>
      input.executionTargetId?.startsWith("ssh:") &&
      input.cwd.startsWith("/") &&
      !input.relativePath
        .split("/")
        .some((component) => !component || component === "." || component === "..")
        ? Effect.sync(() =>
            issueWorkspacePreviewGrant({ ...input, executionTargetId: input.executionTargetId! }),
          )
        : Effect.fail(new ProjectReadFilePreviewError({ message: "Invalid remote preview path." })),
    [WS_METHODS.projectsStatFile]: (input: ProjectFileStatInput) =>
      observeRpcEffect(WS_METHODS.projectsStatFile, statFile(context, input), {
        "rpc.aggregate": "workspace",
      }),
    [WS_METHODS.projectsWriteFile]: (
      input: Parameters<WsRpcContext["workspaceRuntime"]["files"]["writeFile"]>[0],
      options?: WsRpcCallOptions,
    ) =>
      observeRpcEffect(
        WS_METHODS.projectsWriteFile,
        writePatchAware(input, patchConnection(options?.client.id), (value) =>
          context.workspaceRuntime.files
            .writeFile(value)
            .pipe(Effect.mapError(projectWriteFileError)),
        ),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsWriteFileUpload]: (
      input: ProjectWriteFileUploadInput,
      options?: WsRpcCallOptions,
    ) =>
      observeRpcEffect(
        WS_METHODS.projectsWriteFileUpload,
        receiveUploadPart(input, patchConnection(options?.client.id)),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsWriteFileProgress]: (
      input: { readonly operationId: string },
      options?: WsRpcCallOptions,
    ) =>
      observeRpcEffect(
        WS_METHODS.projectsWriteFileProgress,
        Effect.sync(() =>
          readPatchProgress(input.operationId, patchConnection(options?.client.id)),
        ),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.shellOpenInEditor]: (input: Parameters<WsRpcContext["open"]["openInEditor"]>[0]) =>
      observeRpcEffect(WS_METHODS.shellOpenInEditor, context.open.openInEditor(input), {
        "rpc.aggregate": "workspace",
      }),
    [WS_METHODS.shellOpenInTerminal]: (
      input: Parameters<WsRpcContext["open"]["openInTerminal"]>[0],
    ) =>
      observeRpcEffect(WS_METHODS.shellOpenInTerminal, context.open.openInTerminal(input), {
        "rpc.aggregate": "workspace",
      }),
    [WS_METHODS.shellOpenPath]: (input: Parameters<WsRpcContext["open"]["openPath"]>[0]) =>
      observeRpcEffect(WS_METHODS.shellOpenPath, context.open.openPath(input), {
        "rpc.aggregate": "workspace",
      }),
  };
}
