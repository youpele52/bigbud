import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { asSshOwnerBackground, isBackgroundSignal } from "../../ssh/sshOwnerBackground.ts";
import type { ExecuteGitInput } from "../Services/GitCore.ts";
import { executeOwnedWorkspaceGit, type DirectWorkspaceGitOwner } from "./GitCore.ssh.owner.ts";

const executionTargetId = "ssh:host=example&transport=direct-ssh";
const status: ExecuteGitInput = {
  operation: "GitCore.statusDetails.status",
  cwd: "/srv/repo",
  executionTargetId,
  args: ["status", "--porcelain=2", "--branch", "-uall"],
  allowNonZeroExit: true,
};

describe("remote status polls reach the owner as background work", () => {
  it("marks the owner request's signal only inside a background region", async () => {
    const marked: boolean[] = [];
    const owner: DirectWorkspaceGitOwner = {
      execute: async (_request, signal) => {
        marked.push(isBackgroundSignal(signal));
        return { code: 0, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false };
      },
    };
    const request = executeOwnedWorkspaceGit(owner, status, executionTargetId);
    await Effect.runPromise(request);
    await Effect.runPromise(asSshOwnerBackground(request));
    expect(marked).toEqual([false, true]);
  });
});
