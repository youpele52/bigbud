import { execFileSync } from "node:child_process";
import { Effect } from "effect";
import { GitCommandError } from "@bigbud/contracts/workspace/git.errors.ts";
import type { GitCoreShape } from "../src/git/Services/GitCore.ts";
import type { ExecuteGitInput } from "../src/git/Services/GitCore.execution.ts";

/** GitCore for orchestration integration tests; worktree inventory uses the real fixture repo. */
export function makeIntegrationGitCore(renameBranch: GitCoreShape["renameBranch"]): GitCoreShape {
  const execute: GitCoreShape["execute"] = (input: ExecuteGitInput) =>
    Effect.try({
      try: () => ({
        code: 0,
        stdout: execFileSync("git", [...input.args], {
          cwd: input.cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer: input.maxOutputBytes,
        }),
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      }),
      catch: (cause) =>
        new GitCommandError({
          operation: input.operation,
          command: `git ${input.args.join(" ")}`,
          cwd: input.cwd,
          detail: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });
  return {
    execute,
    isInsideWorkTree: () => Effect.succeed(true),
    renameBranch,
  } as unknown as GitCoreShape;
}
