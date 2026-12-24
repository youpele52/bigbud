import { Context, Effect } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { captureWorktreePathIdentity } from "../../retention/worktreeRuntimeLease.ts";

/**
 * Reads a worktree folder's identity from disk. A replay provides a reader that returns `null`:
 * the folder may be gone or replaced since the event, and baselines do not compare identity.
 */
export const WorktreeIdentityReader = Context.Reference<
  (worktreePath: string) => Promise<{
    readonly canonicalPath: string;
    readonly device: number;
    readonly inode: number;
  } | null>
>("bigbud/persistence/WorktreeIdentityReader", {
  defaultValue: () => captureWorktreePathIdentity,
});

/** Ordinary metadata writes must not adopt a replacement folder or erase a missing checkout's identity. */
export function resolveProjectionWorktreeIdentity(
  sql: SqlClient.SqlClient,
  threadId: string,
  worktreePath: string | null,
  readIdentity: (typeof WorktreeIdentityReader)["Service"],
) {
  return Effect.gen(function* () {
    if (worktreePath === null) return null;
    const [saved] = yield* sql<{
      readonly canonicalPath: string;
      readonly device: number;
      readonly inode: number;
    }>`SELECT worktree_canonical_path AS "canonicalPath", worktree_device AS device, worktree_inode AS inode
      FROM projection_threads WHERE thread_id = ${threadId} AND worktree_path = ${worktreePath}
        AND worktree_canonical_path IS NOT NULL AND worktree_device IS NOT NULL AND worktree_inode IS NOT NULL`;
    if (saved) return saved;
    return yield* Effect.tryPromise({
      try: () => readIdentity(worktreePath),
      catch: () => null,
    });
  });
}
