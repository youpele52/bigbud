import { Effect } from "effect";

import { isLocalExecutionTarget } from "../executionTargets.ts";
import { asSshOwnerBackground } from "../ssh/sshOwnerBackground.ts";
import type { GitCoreShape } from "./Services/GitCore.ts";
import type { GitManagerShape } from "./Services/GitManager.ts";
import type { GitStatusBroadcasterShape } from "./Services/GitStatusBroadcaster.ts";
import type { RemoteGitStatusInvalidationShape } from "./Services/RemoteGitStatusInvalidation.ts";

export function makeGitStatusRefresh(input: {
  readonly gitManager: Pick<GitManagerShape, "invalidateStatus">;
  readonly gitStatusBroadcaster: Pick<
    GitStatusBroadcasterShape,
    "invalidateLocal" | "invalidateRemote"
  >;
  readonly remoteGitStatusInvalidation: RemoteGitStatusInvalidationShape;
}) {
  return (cwd: string, executionTargetId?: string) => {
    if (!executionTargetId || isLocalExecutionTarget(executionTargetId)) {
      return input.gitManager.invalidateStatus(cwd).pipe(
        Effect.flatMap(() => input.gitStatusBroadcaster.invalidateLocal(cwd)),
        Effect.flatMap(() => input.gitStatusBroadcaster.invalidateRemote(cwd)),
      );
    }
    return input.remoteGitStatusInvalidation.invalidate({ cwd, executionTargetId });
  };
}

/**
 * `git.refreshStatus`: the web's automatic status query (interval, focus, reconnect). A remote
 * read is background owner work, so it never takes an SSH target's one sign-in prompt.
 */
export function makeGitStatusRead(input: {
  readonly gitManager: Pick<GitManagerShape, "status">;
  readonly git: Pick<GitCoreShape, "status">;
}) {
  return (statusInput: Parameters<GitManagerShape["status"]>[0]) =>
    isLocalExecutionTarget(statusInput.executionTargetId)
      ? input.gitManager.status(statusInput)
      : input.git.status(statusInput).pipe(asSshOwnerBackground);
}
