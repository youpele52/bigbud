/**
 * `projects.writeFile` around a patch save (E4c review rounds 1 and 2): a malformed patch never
 * reaches a backend (one that ignored it would write ""), only the connection that uploaded a
 * save's inserted bytes may use them and read its progress, and the upload is discarded on
 * every exit, so a save that fails before taking it never holds server memory.
 *
 * @module wsRpcHandlers.workspace.patch
 */
import {
  ProjectWriteFileError,
  type ProjectWriteFileInput,
} from "@bigbud/contracts/workspace/project.ts";
import { Effect } from "effect";

import { patchInputProblem } from "../workspace/WorkspaceFilePatch.guard.ts";
import { claimPatchProgress } from "../workspace/WorkspaceFilePatch.progress.ts";
import { discardPatchUpload, patchUploadOwnedBy } from "../workspace/WorkspaceFilePatch.upload.ts";

const refuse = (message: string) =>
  Effect.fail(new ProjectWriteFileError({ message, writeDisposition: "not-dispatched" }));

export function writePatchAware<A, R>(
  input: ProjectWriteFileInput,
  owner: string,
  write: (input: ProjectWriteFileInput) => Effect.Effect<A, ProjectWriteFileError, R>,
): Effect.Effect<A, ProjectWriteFileError, R> {
  return Effect.suspend(() => {
    const operationId = input.operationId;
    if (input.patch === undefined || operationId === undefined) {
      const problem = patchInputProblem(input);
      return problem ? refuse(problem) : write(input);
    }
    if (!patchUploadOwnedBy(operationId, owner))
      return refuse("This save belongs to another connection.");
    const problem = patchInputProblem(input);
    const run = problem
      ? refuse(problem)
      : Effect.sync(() => claimPatchProgress(operationId, owner)).pipe(
          Effect.andThen(write(input)),
        );
    return run.pipe(Effect.ensuring(Effect.sync(() => discardPatchUpload(operationId, owner))));
  });
}
