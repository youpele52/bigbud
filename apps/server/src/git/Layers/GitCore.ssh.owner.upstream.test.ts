import { Effect, Path } from "effect";
import { describe, expect, it, vi } from "vitest";

import type { ExecuteGitInput, ExecuteGitResult } from "../Services/GitCore.ts";
import { makeRemoteGitOps } from "./GitCore.remoteOps.ts";
import { selectHistoryRead } from "./GitCore.ssh.owner.history.ts";
import type {
  DirectWorkspaceGitHistoryRequest,
  DirectWorkspaceGitTemplateRequest,
} from "./GitCore.ssh.owner.ts";
import { makeSshGitExecutor } from "./GitCore.ssh.ts";
import { makeGitHelpers } from "./GitCoreExecutor.ts";
import { makeRemoteOps } from "./GitStatus.remotes.ts";
import { makeUpstreamOps } from "./GitStatus.upstream.ts";

const executionTargetId = "ssh:host=example&transport=direct-ssh";
const cwd = "/srv/repo";
const UPSTREAM_ARGS = ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"];
const upstreamInput: ExecuteGitInput = {
  executionTargetId,
  cwd,
  operation: "GitCore.resolveCurrentUpstream",
  args: UPSTREAM_ARGS,
  allowNonZeroExit: true,
};
const exit = (code: number, stdout = "", stderr = ""): ExecuteGitResult => ({
  code,
  stdout,
  stderr,
  stdoutTruncated: false,
  stderrTruncated: false,
});

function fixture(upstream: ExecuteGitResult) {
  const history = vi.fn(async (_request: DirectWorkspaceGitHistoryRequest) => upstream);
  const template = vi.fn(async (request: DirectWorkspaceGitTemplateRequest) =>
    request.action === "remoteNames" ? exit(0, "origin\n") : exit(1),
  );
  const refuse = vi.fn(async (): Promise<ExecuteGitResult> => {
    throw new Error("unexpected status read");
  });
  const git = makeSshGitExecutor({
    execute: refuse,
    history: { execute: history },
    template: { execute: template },
  });
  return { git, history, template };
}

const resolveUpstream = (git: ReturnType<typeof makeSshGitExecutor>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const helpers = makeGitHelpers((input) => git({ ...input, executionTargetId }));
    const ops = yield* makeUpstreamOps(helpers, path, makeRemoteOps(helpers, path), () => false);
    return yield* ops.resolveCurrentUpstream(cwd);
  }).pipe(Effect.provide(Path.layer), Effect.runPromise);

describe("direct SSH upstream lookup", () => {
  it("maps the exact status/push/pull upstream read to the fixed upstreamRef recipe", () => {
    expect(selectHistoryRead(upstreamInput)).toEqual({ action: "upstreamRef", paths: [] });
  });

  it.each([
    ["shorthand", { args: ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"] }],
    ["extra argument", { args: [...UPSTREAM_ARGS, "--"] }],
    ["another ref", { args: ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "HEAD"] }],
    ["missing flag", { args: ["rev-parse", "--abbrev-ref", "@{upstream}"] }],
    ["another operation", { operation: "GitCore.execute" }],
    ["output cap", { maxOutputBytes: 100 }],
    ["timeout", { timeoutMs: 10 }],
    ["environment", { env: { GIT_DIR: "/elsewhere" } }],
    ["strict exit", { allowNonZeroExit: false }],
  ] as const)("refuses a %s variant", (_, override) => {
    expect(selectHistoryRead({ ...upstreamInput, ...override })).toBeUndefined();
  });

  it("resolves a configured upstream through the owner", async () => {
    const { git, history, template } = fixture(exit(0, "origin/feature/x\n"));
    await expect(resolveUpstream(git)).resolves.toEqual({
      upstreamRef: "origin/feature/x",
      remoteName: "origin",
      upstreamBranch: "feature/x",
    });
    expect(history).toHaveBeenCalledExactlyOnceWith(
      { action: "upstreamRef", paths: [], executionTargetId, cwd },
      expect.any(AbortSignal),
    );
    expect(template).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no upstream configured", "fatal: no upstream configured for branch 'feature'\n"],
    ["detached HEAD", "fatal: HEAD does not point to a branch\n"],
  ])("maps %s to no upstream, not an error", async (_, stderr) => {
    const { git, history, template } = fixture(exit(128, "", stderr));
    await expect(resolveUpstream(git)).resolves.toBeNull();
    expect(history).toHaveBeenCalledTimes(1);
    expect(template).not.toHaveBeenCalled();
  });

  it("records timestamps using the real direct-owner worktree recipe across linked worktrees", async () => {
    const history = vi.fn(async () => exit(0, "origin/main\n"));
    const template = vi.fn(async (request: DirectWorkspaceGitTemplateRequest) => {
      if (request.action === "remoteNames") return exit(0, "origin\n");
      if (request.action === "worktreeList")
        return exit(0, "worktree /srv/repo\nHEAD abc\n\nworktree /srv/linked\nHEAD abc\n\n");
      return exit(1);
    });
    const git = makeSshGitExecutor({
      execute: async () => exit(1),
      history: { execute: history },
      template: { execute: template },
    });
    const [recorded, linked, isolated] = await Effect.gen(function* () {
      const path = yield* Path.Path;
      const helpers = makeGitHelpers((input) => git({ ...input, executionTargetId }));
      const remotes = makeRemoteOps(helpers, path);
      const first = yield* makeUpstreamOps(helpers, path, remotes, () => false, {
        directOwner: true,
      });
      const second = yield* makeUpstreamOps(helpers, path, remotes, () => false, {
        directOwner: true,
      });
      yield* first.rememberExplicitFetch(cwd, "origin");
      return yield* Effect.all([
        first.lastFetchForStatus(cwd),
        first.lastFetchForStatus("/srv/linked"),
        second.lastFetchForStatus(cwd),
      ]);
    }).pipe(Effect.provide(Path.layer), Effect.runPromise);
    expect(recorded).toEqual(expect.any(String));
    expect(linked).toBe(recorded);
    expect(isolated).toBeNull();
    expect(template.mock.calls.some(([request]) => request.action === "worktreeList")).toBe(true);
  });

  it("refuses an explicit direct-owner fetch rather than claiming it succeeded", async () => {
    const target = makeSshGitExecutor({
      execute: async () => exit(0, "# branch.head main\n"),
      statusMetadata: { execute: async () => exit(0, "ssh://example/repo\n") },
    });
    const failure = await Effect.gen(function* () {
      const forTarget = yield* makeRemoteGitOps(target, yield* Path.Path, "/unused");
      const { statusOps } = yield* forTarget(executionTargetId);
      return yield* Effect.flip(statusOps.fetch(cwd));
    }).pipe(Effect.provide(Path.layer), Effect.runPromise);
    expect(failure.detail).toMatch(/not supported|not available|not permitted|refus/i);
  });

  it("skips the status-time upstream refresh, which the owner cannot fetch for", async () => {
    const { history } = fixture(exit(0, "origin/main\n"));
    const status = vi.fn(async () => exit(0, "# branch.head main\n"));
    const target = makeSshGitExecutor({
      execute: status,
      statusMetadata: {
        execute: async ({ action }) => exit(action.startsWith("origin") ? 128 : 0),
      },
      history: { execute: history },
    });
    const details = await Effect.gen(function* () {
      const forTarget = yield* makeRemoteGitOps(target, yield* Path.Path, "/unused");
      const { statusOps } = yield* forTarget(executionTargetId);
      return yield* statusOps.statusDetails(cwd);
    }).pipe(Effect.provide(Path.layer), Effect.runPromise);
    expect(details).toMatchObject({ isRepo: true, branch: "main" });
    expect(history).not.toHaveBeenCalled();
  });
});
