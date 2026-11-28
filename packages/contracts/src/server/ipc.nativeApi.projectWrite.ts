import type * as ProjectWritePatch from "../workspace/projectWritePatch";

/** E4c patch-save companions of `projects.writeFile` on the native API. */
export interface ProjectWritePatchNativeApi {
  /** Progress of a large patch save by its operation id. */
  writeFileProgress: (
    input: ProjectWritePatch.ProjectWriteFileProgressInput,
  ) => Promise<ProjectWritePatch.ProjectWriteFileProgress>;
  /** One part of a large patch save's inserted bytes (review finding 1). */
  writeFileUpload: (
    input: ProjectWritePatch.ProjectWriteFileUploadInput,
  ) => Promise<ProjectWritePatch.ProjectWriteFileUploadResult>;
}
