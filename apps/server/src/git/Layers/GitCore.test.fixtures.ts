import { Effect } from "effect";
import type { GitCoreShape } from "../Services/GitCore.ts";

/** GitCore for orchestration fixtures whose workspace is intentionally not a repository. */
export const nonRepositoryGitCore = {
  execute: () =>
    Effect.succeed({
      code: 128,
      stdout: "",
      stderr: "fatal: not a git repository",
      stdoutTruncated: false,
      stderrTruncated: false,
    }),
  isInsideWorkTree: () => Effect.succeed(false),
} as unknown as GitCoreShape;
