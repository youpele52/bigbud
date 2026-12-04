import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecuteGitInput } from "../Services/GitCore.ts";
import { makeWorktreeInventory } from "./WorktreeInventory.ts";
import { selectTemplate } from "./GitCore.ssh.owner.templates.ts";
import { NOT_A_REPOSITORY_DETAIL, porcelainLinesToNul } from "./WorktreeInventory.owner.ts";

const direct = "ssh:host=dev-1&auth=password&transport=direct-ssh";
const ok = (stdout: string) => ({
  code: 0,
  stdout,
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
});

function fixture(inside: boolean, porcelain = "") {
  const calls: ExecuteGitInput[] = [];
  const inventory = makeWorktreeInventory({
    isInsideWorkTree: (cwd, target) => {
      expect([cwd, target]).toEqual(["/", direct]);
      return Effect.succeed(inside);
    },
    execute: (input) => {
      calls.push(input);
      return Effect.succeed(ok(porcelain));
    },
  });
  return { calls, inventory };
}

beforeEach(() => vi.stubEnv("BIGBUD_REMOTE_AGENT_TRANSPORT", "agent"));
afterEach(() => vi.unstubAllEnvs());

describe("direct-SSH worktree inventory over the owner", () => {
  it("reports a non-repository root as not a repository without running any listing", async () => {
    const { calls, inventory } = fixture(false);
    const error = await Effect.runPromise(
      inventory({ cwd: "/", executionTargetId: direct }).pipe(Effect.flip),
    );
    expect(error.detail).toBe(NOT_A_REPOSITORY_DETAIL);
    expect(calls).toEqual([]);
  });

  it("lists with only the owner-admitted read-only template and derives the repository", async () => {
    const { calls, inventory } = fixture(
      true,
      "worktree /srv/repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /srv/trees/b\nHEAD def\ndetached\n\n",
    );
    const listing = await Effect.runPromise(
      inventory({ cwd: "/", executionTargetId: direct, selectedPath: "/srv/trees/b" }),
    );
    expect(calls).toHaveLength(1);
    expect(selectTemplate(calls[0]!)).toMatchObject({ action: "worktreeList", operands: [] });
    expect(listing).toMatchObject({
      repository: "/srv/repo/.git",
      local: false,
      linkedCount: 1,
      selectedPath: "/srv/trees/b",
    });
    expect(listing.entries.map((entry) => [entry.path, entry.branch])).toEqual([
      ["/srv/repo", "main"],
      ["/srv/trees/b", null],
    ]);
  });

  it("keeps agent targets on the exact NUL-delimited recipes", async () => {
    const args: string[][] = [];
    const listing = await Effect.runPromise(
      makeWorktreeInventory({
        isInsideWorkTree: () => Effect.die("agent targets do not use the owner check"),
        execute: (input) => {
          args.push([...input.args]);
          return Effect.succeed(
            ok(input.args[0] === "rev-parse" ? "/r/.git\n" : "worktree /r\0HEAD a\0\0"),
          );
        },
      })({ cwd: "/r", executionTargetId: "ssh:host=dev-1&transport=agent" }),
    );
    expect(args[1]).toEqual(["worktree", "list", "--porcelain", "-z"]);
    expect(listing.repository).toBe("/r/.git");
  });

  it("maps Git's own not-a-repository failure to the same plain detail", async () => {
    const error = await Effect.runPromise(
      makeWorktreeInventory({
        isInsideWorkTree: () => Effect.die("unused"),
        execute: () =>
          Effect.succeed({
            ...ok(""),
            code: 128,
            stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
          }),
      })({ cwd: "/root", executionTargetId: "ssh:host=dev-1&transport=agent" }).pipe(Effect.flip),
    );
    expect(error.detail).toBe(NOT_A_REPOSITORY_DETAIL);
  });

  it("converts line porcelain, including bare and a trailing blank line", () => {
    expect(porcelainLinesToNul("worktree /bare\nbare\n\n")).toBe("worktree /bare\0bare\0\0");
    expect(() => porcelainLinesToNul("\n")).toThrow();
  });
});
