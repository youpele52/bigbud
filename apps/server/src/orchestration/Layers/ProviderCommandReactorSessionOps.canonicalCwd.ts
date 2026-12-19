import { realpath } from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";
import { isLocalExecutionTarget } from "../../executionTargets.ts";

/**
 * Verified turn dispatch uses Git's canonical worktree path, while thread
 * defaults use the stored workspace root, which may be an alias (for example
 * `/var` vs `/private/var` on macOS). Canonicalize local defaults so the same
 * directory never reads as a workspace change that drops the resume cursor or
 * restarts the provider session.
 */
export const canonicalLocalSessionCwd = Effect.fn("canonicalLocalSessionCwd")(function* (
  cwd: string,
  targets: {
    readonly providerRuntimeExecutionTargetId: string;
    readonly workspaceExecutionTargetId: string;
  },
) {
  if (
    !isLocalExecutionTarget(targets.providerRuntimeExecutionTargetId) ||
    !isLocalExecutionTarget(targets.workspaceExecutionTargetId) ||
    !path.isAbsolute(cwd)
  )
    return cwd;
  return yield* Effect.tryPromise(() => realpath(cwd)).pipe(Effect.orElseSucceed(() => cwd));
});
