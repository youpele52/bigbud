/**
 * E4d preview companions on the WebSocket: binds a preview's held text (`textParts`) to the
 * connection that read it, serves its parts to that connection only, and answers the Direct
 * SSH "changed on disk" stat.
 *
 * @module wsRpcHandlers.workspace.readPreview
 */
import { Effect, Schema } from "effect";

import {
  ProjectReadFilePreviewError,
  type ProjectReadFilePreviewResult,
} from "@bigbud/contracts/workspace/project.ts";
import type {
  ProjectFileStatInput,
  ProjectFileStatResult,
  ProjectReadFilePreviewPartInput,
} from "@bigbud/contracts/workspace/projectReadPreview.ts";

import { WorkspacePathOutsideRootError } from "../workspace/Services/WorkspacePaths";
import {
  bindPreviewParts,
  releasePreviewParts,
  takePreviewPart,
} from "../workspace/WorkspaceFilePreview.parts.ts";
import type { WsRpcContext } from "./wsRpcContext";

const GONE =
  "This file's text is no longer held on the server (it was dropped or another window read it). Reload the file.";

/** Gives a preview's held text to `connection` before the reply leaves. */
export function bindPreviewToConnection<A extends Pick<ProjectReadFilePreviewResult, "textParts">>(
  result: A,
  connection: string,
): A {
  if (result.textParts) bindPreviewParts(result.textParts.handle, connection);
  return result;
}

export function readPreviewPart(
  input: ProjectReadFilePreviewPartInput,
  connection: string,
): Effect.Effect<{ readonly text: string }, ProjectReadFilePreviewError> {
  return Effect.suspend(() => {
    if (input.release) {
      releasePreviewParts(input.handle, connection);
      return Effect.succeed({ text: "" });
    }
    const answer = takePreviewPart(input.handle, input.index, connection);
    return answer.kind === "text"
      ? Effect.succeed({ text: answer.text })
      : Effect.fail(new ProjectReadFilePreviewError({ message: GONE }));
  });
}

export function statFile(
  context: WsRpcContext,
  input: ProjectFileStatInput,
): Effect.Effect<ProjectFileStatResult, ProjectReadFilePreviewError> {
  const stat = context.workspaceRuntime.files.statFile;
  if (!stat) return Effect.succeed({ unsupported: true });
  return stat(input).pipe(
    Effect.mapError((cause) => {
      const message = Schema.is(WorkspacePathOutsideRootError)(cause)
        ? "Workspace file path must stay within the project root."
        : `Failed to check workspace file: ${cause.detail}`;
      return new ProjectReadFilePreviewError({ message, cause });
    }),
  );
}
