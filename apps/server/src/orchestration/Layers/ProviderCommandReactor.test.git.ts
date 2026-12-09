import path from "node:path";
import { Effect } from "effect";

import type { GitCoreShape } from "../../git/Services/GitCore.ts";
import type { ExecuteGitInput } from "../../git/Services/GitCore.execution.ts";

/** A narrow GitCore implementation for reactor tests that inspect worktree inventory. */
export function makeReactorTestGitCore(renameBranch: GitCoreShape["renameBranch"]): GitCoreShape {
  const execute: GitCoreShape["execute"] = (input: ExecuteGitInput) => {
    const stdout = input.args.includes("--git-common-dir")
      ? `${path.join(input.cwd, ".git")}\n`
      : input.args.includes("list") && input.args.includes("--porcelain")
        ? [
            `worktree ${input.cwd}`,
            "HEAD 0123456789abcdef0123456789abcdef01234567",
            "branch refs/heads/main",
            "",
            "",
          ].join("\0")
        : null;
    if (stdout === null) return Effect.die(new Error("Unexpected Git command in reactor test"));
    return Effect.succeed({
      code: 0,
      stdout,
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
    });
  };
  const unsupported = () =>
    Effect.die(new Error("Unexpected GitCore call in reactor test")) as never;
  return {
    execute,
    isInsideWorkTree: () => Effect.succeed(true),
    renameBranch,
    status: unsupported,
    statusDetails: unsupported,
    statusDetailsLocal: unsupported,
    prepareCommitContext: unsupported,
    commit: unsupported,
    pushCurrentBranch: unsupported,
    readRangeContext: unsupported,
    readConfigValue: unsupported,
    listWorkspaceFiles: unsupported,
    filterIgnoredPaths: unsupported,
    listBranches: unsupported,
    listCommits: unsupported,
    getCommitDetails: unsupported,
    getCommitFileDiff: unsupported,
    readWorkingTreeDiff: unsupported,
    pullCurrentBranch: unsupported,
    fetch: unsupported,
    discardChanges: unsupported,
    createWorktree: unsupported,
    fetchPullRequestBranch: unsupported,
    ensureRemote: unsupported,
    fetchRemoteBranch: unsupported,
    setBranchUpstream: unsupported,
    removeWorktree: unsupported,
    deleteBranch: unsupported,
    createBranch: unsupported,
    checkoutBranch: unsupported,
    initRepo: unsupported,
    listLocalBranchNames: unsupported,
  };
}
