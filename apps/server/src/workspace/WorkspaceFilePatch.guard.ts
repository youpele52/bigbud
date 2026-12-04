/**
 * E4c review finding 6: a patch save carries its edits, not its contents (`contents` is ""), so
 * a writer that doesn't apply patches must refuse one rather than write the empty contents over
 * the file. Every writer and the RPC entry use these checks; all refusals are `not-dispatched`.
 *
 * @module WorkspaceFilePatch.guard
 */
import type { ProjectWriteFileInput } from "@bigbud/contracts/workspace/project.ts";

import { WorkspaceFileSystemError } from "./Services/WorkspaceFileSystem.ts";

/** Why a patch request can't be a patch save on any backend, or undefined. */
export function patchInputProblem(input: ProjectWriteFileInput): string | undefined {
  if (input.patch === undefined) return undefined;
  if (input.expectedSha256 === undefined) return "A patch save needs the base SHA-256.";
  if (input.createOnly) return "A patch save can't create a file.";
  if (input.contents !== "") return "A patch save carries only its edits.";
  return undefined;
}

/** The refusal a writer without patch saves gives a patch request (undefined: not a patch). */
export function refuseUnsupportedPatch(
  input: ProjectWriteFileInput,
  operation: string,
): WorkspaceFileSystemError | undefined {
  if (input.patch === undefined) return undefined;
  return new WorkspaceFileSystemError({
    cwd: input.cwd,
    relativePath: input.relativePath,
    operation,
    detail: "This backend can't save patches; nothing was written.",
    retryable: false,
    writeDisposition: "not-dispatched",
  });
}
