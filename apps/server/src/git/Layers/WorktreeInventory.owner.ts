import path from "node:path";
import { Effect } from "effect";
import type { GitCommandError } from "@bigbud/contracts/workspace/git.errors.ts";
import type { WorktreeContext, WorktreeEntry } from "@bigbud/contracts/workspace/worktrees.ts";
import type { GitCoreShape } from "../Services/GitCore.ts";

/**
 * Read-only worktree inventory for a direct-SSH workspace through the Rust owner. The owner admits
 * only fixed recipes: `rev-parse --is-inside-work-tree` (repository check) and the
 * `worktree list --porcelain` template (`worktreeList`), not the local path's
 * `--git-common-dir`/`-z` recipes. The repository is derived from the main worktree entry.
 *
 * @module WorktreeInventory.owner
 */

export const NOT_A_REPOSITORY_DETAIL =
  "This folder is not a Git repository, so it has no worktrees.";

/** Git's porcelain without `-z`: one attribute per line, a blank line after each record. */
export function porcelainLinesToNul(output: string): string {
  const records = output
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/u)
    .map((record) => record.replace(/^\n+|\n+$/gu, ""))
    .filter((record) => record.length > 0);
  if (records.length === 0) throw new Error("Empty Git worktree inventory.");
  return `${records.map((record) => record.split("\n").join("\0")).join("\0\0")}\0\0`;
}

/** The main worktree's Git directory: the bare repository itself, or its `.git`. */
export function ownerRepositoryPath(entries: readonly WorktreeEntry[]): string {
  const main = entries.find((entry) => entry.main);
  if (!main) throw new Error("Git worktree inventory has no main worktree.");
  return main.bare ? main.path : path.posix.join(main.path, ".git");
}

export type OwnerWorktreeListing =
  | { readonly kind: "not-repository" }
  | { readonly kind: "listed"; readonly porcelain: string };

/** Uses the owner-supported recipes only; a non-repository root is a typed outcome, not a failure. */
export function readOwnerWorktreeListing(
  git: Pick<GitCoreShape, "execute" | "isInsideWorkTree">,
  input: WorktreeContext,
): Effect.Effect<OwnerWorktreeListing, GitCommandError> {
  return Effect.gen(function* () {
    const inside = yield* git.isInsideWorkTree(input.cwd, input.executionTargetId);
    if (!inside) return { kind: "not-repository" } as const;
    const result = yield* git.execute({
      cwd: input.cwd,
      ...(input.executionTargetId !== undefined
        ? { executionTargetId: input.executionTargetId }
        : {}),
      operation: "worktree.inventory",
      args: ["worktree", "list", "--porcelain"],
    });
    return { kind: "listed", porcelain: result.stdout } as const;
  });
}
