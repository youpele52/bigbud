import { mkdtemp, mkdir, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { OrchestrationProject, OrchestrationThread } from "@bigbud/contracts";
import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitCoreShape } from "../../git/Services/GitCore.ts";
import { resolveDispatchWorkspace } from "./ProviderCommandReactorSessionOps.workspace.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "bigbud-next-turn-workspace-"));
  roots.push(directory);
  const root = path.join(directory, "repo");
  const worktree = path.join(directory, "feature");
  await mkdir(root, { recursive: true });
  await mkdir(worktree, { recursive: true });
  const canonicalWorktree = await realpath(worktree);
  const listing = [
    `worktree ${root}\0HEAD abc\0branch refs/heads/main`,
    `worktree ${worktree}\0HEAD def\0branch refs/heads/feature`,
  ].join("\0\0");
  const git = {
    execute: vi.fn(({ args }: { args: string[] }) =>
      Effect.succeed({
        code: 0,
        stdout: args[0] === "rev-parse" ? `${root}/.git\n` : `${listing}\0\0`,
        stderr: "",
        stdoutTruncated: false,
      }),
    ),
    isInsideWorkTree: vi.fn(() => Effect.succeed(true)),
  } as unknown as GitCoreShape;
  const projectId = ProjectId.makeUnsafe("workspace-project");
  const thread = {
    id: ThreadId.makeUnsafe("workspace-thread"),
    projectId,
    workspaceExecutionTargetId: "local",
    worktreePath: null,
  } as unknown as OrchestrationThread;
  const project = {
    id: projectId,
    workspaceRoot: root,
    workspaceExecutionTargetId: "local",
    deletedAt: null,
  } as unknown as OrchestrationProject;
  const identity = await stat(worktree);
  const selection: NextTurnWorkspace = {
    cwd: canonicalWorktree,
    name: path.basename(worktree),
    branch: "feature",
    repository: path.resolve(`${root}/.git`),
    identity: `${identity.dev}:${identity.ino}`,
    executionTargetId: "local",
  };
  return { git, project, thread, selection, worktree: canonicalWorktree, root };
}

describe("dispatch-time next-turn workspace verification", () => {
  it("revalidates canonical path, Git identity, branch, repository, and target", async () => {
    const test = await fixture();
    const verified = await Effect.runPromise(
      resolveDispatchWorkspace({
        git: test.git,
        project: test.project,
        thread: test.thread,
        selected: test.selection,
      }),
    );
    expect(verified).toMatchObject({
      cwd: test.worktree,
      branch: "feature",
      executionTargetId: "local",
    });
    await expect(
      Effect.runPromise(
        resolveDispatchWorkspace({
          git: test.git,
          project: test.project,
          thread: test.thread,
          selected: { ...test.selection, identity: "stale:identity" },
        }),
      ),
    ).rejects.toThrow("identity, name, branch, or execution target changed");
  });

  it("falls back to the verified main checkout when the selected directory was removed", async () => {
    const test = await fixture();
    await rm(test.worktree, { recursive: true, force: true });
    const verified = await Effect.runPromise(
      resolveDispatchWorkspace({
        git: test.git,
        project: test.project,
        thread: test.thread,
        selected: test.selection,
      }),
    );
    expect(verified).toMatchObject({
      cwd: await realpath(test.root),
      branch: "main",
      repository: test.selection.repository,
      executionTargetId: "local",
      fallbackFrom: test.selection,
    });
  });

  it("does not fall back when a selected path is absent from inventory but still exists", async () => {
    const test = await fixture();
    const execute = test.git.execute as unknown as ReturnType<typeof vi.fn>;
    execute.mockImplementation(({ args }: { args: string[] }) =>
      Effect.succeed({
        code: 0,
        stdout:
          args[0] === "rev-parse"
            ? `${test.root}/.git\n`
            : `worktree ${test.root}\0HEAD abc\0branch refs/heads/main\0\0`,
        stderr: "",
        stdoutTruncated: false,
      }),
    );
    await expect(
      Effect.runPromise(
        resolveDispatchWorkspace({
          git: test.git,
          project: test.project,
          thread: test.thread,
          selected: test.selection,
        }),
      ),
    ).rejects.toThrow("selected worktree is unavailable");
  });

  it("uses the current branch for a still-identical selected checkout", async () => {
    const test = await fixture();
    const changedBranch = test.git.execute as unknown as ReturnType<typeof vi.fn>;
    changedBranch.mockImplementation(({ args }: { args: string[] }) =>
      Effect.succeed({
        code: 0,
        stdout:
          args[0] === "rev-parse"
            ? `${test.root}/.git\n`
            : `worktree ${test.root}\0HEAD abc\0branch refs/heads/main\0\0worktree ${test.worktree}\0HEAD def\0branch refs/heads/renamed\0\0`,
        stderr: "",
        stdoutTruncated: false,
      }),
    );
    const verified = await Effect.runPromise(
      resolveDispatchWorkspace({
        git: test.git,
        project: test.project,
        thread: test.thread,
        selected: test.selection,
      }),
    );
    expect(verified?.branch).toBe("renamed");
  });

  it("rejects remote targets without invoking local Git", async () => {
    const test = await fixture();
    const remoteThread = {
      ...test.thread,
      workspaceExecutionTargetId: "ssh:host=remote",
    } as OrchestrationThread;
    await expect(
      Effect.runPromise(
        resolveDispatchWorkspace({
          git: test.git,
          project: test.project,
          thread: remoteThread,
          selected: { ...test.selection, executionTargetId: "ssh:host=remote" },
        }),
      ),
    ).rejects.toThrow("Nothing was run locally");
    expect(test.git.execute).not.toHaveBeenCalled();
  });
});
