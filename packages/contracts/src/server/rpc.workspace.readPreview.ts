import * as Schema from "effect/Schema";
import * as Rpc from "effect/unstable/rpc/Rpc";

import { WS_METHODS } from "../constants/websocket.constant";
import { ProjectReadFilePreviewError } from "../workspace/project";
import {
  ProjectFileStatInput,
  ProjectFileStatResult,
  ProjectReadFilePreviewPartInput,
  ProjectReadFilePreviewPartResult,
} from "../workspace/projectReadPreview";

/** E4d: one part of a large preview's text (`ProjectReadFilePreviewResult.textParts`). */
export const WsProjectsReadFilePreviewPartRpc = Rpc.make(WS_METHODS.projectsReadFilePreviewPart, {
  payload: ProjectReadFilePreviewPartInput,
  success: ProjectReadFilePreviewPartResult,
  error: ProjectReadFilePreviewError,
});

/** E4d: one file's size and modification time, for the Direct SSH "changed on disk" hint. */
export const WsProjectsStatFileRpc = Rpc.make(WS_METHODS.projectsStatFile, {
  payload: ProjectFileStatInput,
  success: ProjectFileStatResult,
  error: ProjectReadFilePreviewError,
});

/** E4d companions of `projects.readFilePreview`. */
export const WsProjectsReadPreviewRpcs = [
  WsProjectsReadFilePreviewPartRpc,
  WsProjectsStatFileRpc,
  Rpc.make(WS_METHODS.projectsAuthorizeFilePreview, {
    payload: ProjectFileStatInput,
    success: Schema.String,
    error: ProjectReadFilePreviewError,
  }),
] as const;
