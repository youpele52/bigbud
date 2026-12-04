import type * as ProjectReadPreview from "../workspace/projectReadPreview";
import type * as ProjectWritePatch from "../workspace/projectWritePatch";

/** E4c patch-save and E4d preview companions of the `projects` native API. */
export interface ProjectWritePatchNativeApi {
  /** Progress of a large patch save by its operation id. */
  writeFileProgress: (
    input: ProjectWritePatch.ProjectWriteFileProgressInput,
  ) => Promise<ProjectWritePatch.ProjectWriteFileProgress>;
  /** One part of a large patch save's inserted bytes (review finding 1). */
  writeFileUpload: (
    input: ProjectWritePatch.ProjectWriteFileUploadInput,
  ) => Promise<ProjectWritePatch.ProjectWriteFileUploadResult>;
  /** E4d: one part of a large preview's text. */
  readFilePreviewPart: (
    input: ProjectReadPreview.ProjectReadFilePreviewPartInput,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<ProjectReadPreview.ProjectReadFilePreviewPartResult>;
  authorizeFilePreview: (input: ProjectReadPreview.ProjectFileStatInput) => Promise<string>;
  /** E4d: one file's size and modification time (Direct SSH "changed on disk" hint). */
  statFile: (
    input: ProjectReadPreview.ProjectFileStatInput,
  ) => Promise<ProjectReadPreview.ProjectFileStatResult>;
}
