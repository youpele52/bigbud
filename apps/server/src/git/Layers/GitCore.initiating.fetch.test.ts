import { Effect, Path } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ExecuteGitInput, ExecuteGitResult } from "../Services/GitCore.ts";
import { makeGitHelpers } from "./GitCoreExecutor.ts";
import {
  ambientTransportDenied,
  ambientTransportEnvironment,
  InitiatingFetchOwner,
  initiatingTransportUnavailable,
  isInitiatingTransportUnavailable,
  validateFetchOperands,
} from "./GitCore.initiatingTransport.ts";
import { makeGitStatusOps } from "./GitStatus.ts";
import { makeRemoteOps } from "./GitStatus.remotes.ts";
import { makeUpstreamOps } from "./GitStatus.upstream.ts";

const success: ExecuteGitResult = {
  code: 0,
  stdout: "",
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
};

interface LaunchRecord {
  readonly command: string;
  readonly ancestorPid: number;
  readonly args: ReadonlyArray<string>;
}

function gitFixture(
  status: string,
  options?: {
    noUpstream?: boolean;
    ownerRecipes?: boolean;
    branchRemote?: string;
    upstream?: () => string | null;
  },
) {
  const launches: LaunchRecord[] = [];
  const execute = (input: ExecuteGitInput): Effect.Effect<ExecuteGitResult> => {
    const args = input.args;
    const result = (() => {
      if (args[0] === "status") return { ...success, stdout: status };
      if (args[0] === "remote" && args[1] === "get-url")
        return { ...success, stdout: "ssh://u@target.example/repo.git\n" };
      if (args[0] === "remote") return { ...success, stdout: "origin\nother\n" };
      if (args.includes("@{upstream}")) {
        const upstream = options?.upstream
          ? options.upstream()
          : options?.noUpstream
            ? null
            : "origin/main";
        return upstream === null
          ? { ...success, code: 1 }
          : { ...success, stdout: `${upstream}\n` };
      }
      if (args[0] === "worktree") return { ...success, stdout: "worktree /repo\nHEAD abc\n\n" };
      if (args.includes("--git-common-dir"))
        return options?.ownerRecipes
          ? { ...success, code: 1 }
          : { ...success, stdout: `${input.cwd}/.git\n` };
      if (args[0] === "diff") return success;
      if (args[0] === "symbolic-ref" && args[1] === "--short" && options?.branchRemote)
        return { ...success, stdout: "feature\n" };
      if (args[0] === "config" && args[2] === "branch.feature.remote" && options?.branchRemote)
        return { ...success, stdout: `${options.branchRemote}\n` };
      if (args[0] === "symbolic-ref") return { ...success, code: 1 };
      if (args[0] === "rev-parse") return { ...success, code: 1 };
      return success;
    })();
    launches.push({ command: `git ${args.join(" ")}`, ancestorPid: process.pid, args });
    return Effect.succeed(result);
  };
  const helpers = makeGitHelpers(execute);
  const fetch = vi.fn(async (_operands: unknown, _signal: AbortSignal) => "fetched" as const);
  const ownerFetch = (operands: unknown, signal: AbortSignal) => {
    launches.push({ command: "owner://fetch", ancestorPid: process.pid, args: [] });
    return fetch(operands, signal);
  };
  return { launches, fetch, ownerFetch, helpers };
}

function statusOps(fixture: ReturnType<typeof gitFixture>) {
  return Effect.gen(function* () {
    const path = yield* Path.Path;
    return yield* makeGitStatusOps(fixture.helpers, path, "initiating");
  });
}

const cleanStatus = [
  "# branch.head main",
  "# branch.upstream origin/main",
  "# branch.ab +0 -0",
  "",
].join("\n");

describe("owner-controlled initiating fetch", () => {
  beforeEach(() => {});

  it("sends explicit fetch through the owner with the 30 s bound", async () => {
    const fixture = gitFixture(cleanStatus);
    const result = await Effect.runPromise(
      statusOps(fixture).pipe(
        Effect.flatMap((ops) => ops.fetch("/repo")),
        Effect.provideService(InitiatingFetchOwner, {
          fetch: (operands, signal) => fixture.ownerFetch(operands, signal),
        }),
        Effect.provide(Path.layer),
      ),
    );
    expect(result).toEqual({ status: "fetched" });
    expect(fixture.fetch).toHaveBeenCalledExactlyOnceWith(
      { cwd: "/repo", remoteName: "origin", refspecs: [], timeoutMs: 30_000 },
      expect.any(AbortSignal),
    );
    expect(fixture.launches.some(({ args }) => args.includes("fetch"))).toBe(false);
  });

  it("binds background refresh to the owner with the 5 s timeout and 15 s cache", async () => {
    const fixture = gitFixture(cleanStatus);
    await Effect.runPromise(
      statusOps(fixture).pipe(
        Effect.flatMap((ops) =>
          ops.statusDetails("/repo").pipe(Effect.andThen(ops.statusDetails("/repo"))),
        ),
        Effect.provideService(InitiatingFetchOwner, {
          fetch: (operands, signal) => fixture.ownerFetch(operands, signal),
        }),
        Effect.provide(Path.layer),
      ),
    );
    expect(fixture.fetch).toHaveBeenCalledExactlyOnceWith(
      { cwd: "/repo", remoteName: "origin", refspecs: [], timeoutMs: 5_000 },
      expect.any(AbortSignal),
    );
    // Only the owner binding represents transport ancestry; no ambient ssh appears.
    const transports = fixture.launches.filter(
      ({ command }) => command === "owner://fetch" || command.includes("ssh"),
    );
    expect(transports.map(({ command }) => command)).toEqual(["owner://fetch"]);
    expect(transports[0]?.ancestorPid).toBe(process.pid);
  });

  it("reports only a successfully observed fetch and retains it across status reads", async () => {
    const fixture = gitFixture(cleanStatus);
    const [before, after, again] = await Effect.runPromise(
      statusOps(fixture).pipe(
        Effect.flatMap((ops) =>
          Effect.gen(function* () {
            const before = yield* ops.statusDetailsLocal("/repo");
            const after = yield* ops.statusDetails("/repo");
            const again = yield* ops.statusDetails("/repo");
            return [before, after, again] as const;
          }),
        ),
        Effect.provideService(InitiatingFetchOwner, {
          fetch: (operands, signal) => fixture.ownerFetch(operands, signal),
        }),
        Effect.provide(Path.layer),
      ),
    );
    expect(before.lastFetchAt).toBeUndefined();
    expect(after.lastFetchAt).toEqual(expect.any(String));
    expect(again.lastFetchAt).toBe(after.lastFetchAt);
  });

  it("records an explicit fetch even when background refresh is disabled", async () => {
    const fixture = gitFixture(cleanStatus);
    const [before, after] = await Effect.runPromise(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const ops = yield* makeGitStatusOps(fixture.helpers, path, "initiating", undefined, {
          skipStatusRemoteRefresh: true,
        });
        const before = yield* ops.statusDetails("/repo");
        yield* ops.fetch("/repo");
        const after = yield* ops.statusDetails("/repo");
        return [before, after] as const;
      }).pipe(
        Effect.provideService(InitiatingFetchOwner, {
          fetch: (operands, signal) => fixture.ownerFetch(operands, signal),
        }),
        Effect.provide(Path.layer),
      ),
    );
    expect(before.lastFetchAt).toBeNull();
    expect(after.lastFetchAt).toEqual(expect.any(String));
  });

  it("records a successful explicit fetch without an upstream", async () => {
    const fixture = gitFixture("# branch.head feature\n", { noUpstream: true });
    const details = await Effect.runPromise(
      statusOps(fixture).pipe(
        Effect.flatMap((ops) =>
          ops.fetch("/repo").pipe(Effect.andThen(ops.statusDetails("/repo"))),
        ),
        Effect.provideService(InitiatingFetchOwner, { fetch: fixture.ownerFetch }),
        Effect.provide(Path.layer),
      ),
    );
    expect(details.lastFetchAt).toEqual(expect.any(String));
  });

  it("attributes native default fetches only to the configured branch remote", async () => {
    let upstream: string | null = null;
    const fixture = gitFixture("# branch.head feature\n", {
      upstream: () => upstream,
      branchRemote: "other",
    });
    const [withoutUpstream, fetchedRemote, differentRemote] = await Effect.gen(function* () {
      const path = yield* Path.Path;
      const ops = yield* makeGitStatusOps(fixture.helpers, path, "target", undefined, {
        skipStatusRemoteRefresh: true,
      });
      yield* ops.fetch("/repo");
      const withoutUpstream = yield* ops.statusDetails("/repo");
      upstream = "other/main";
      const fetchedRemote = yield* ops.statusDetails("/repo");
      upstream = "origin/main";
      const differentRemote = yield* ops.statusDetails("/repo");
      return [withoutUpstream, fetchedRemote, differentRemote] as const;
    }).pipe(Effect.provide(Path.layer), Effect.runPromise);
    expect(withoutUpstream.lastFetchAt).toEqual(expect.any(String));
    expect(fetchedRemote.lastFetchAt).toBe(withoutUpstream.lastFetchAt);
    expect(differentRemote.lastFetchAt).toBeNull();
  });

  it("records a fetch using only direct-owner repository identity recipes", async () => {
    const fixture = gitFixture(cleanStatus, { ownerRecipes: true });
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const ops = yield* makeUpstreamOps(
          fixture.helpers,
          path,
          makeRemoteOps(fixture.helpers, path),
          () => true,
          { directOwner: true },
        );
        yield* ops.rememberExplicitFetch("/repo", "origin");
        return yield* ops.lastFetchForStatus("/repo");
      }).pipe(Effect.provide(Path.layer)),
    );
    expect(result).toEqual(expect.any(String));
    expect(fixture.launches.some(({ args }) => args.includes("--git-common-dir"))).toBe(false);
  });

  it("isolates observed fetches by repository and operation bundle", async () => {
    const fixture = gitFixture(cleanStatus);
    const [same, otherRepo, otherTarget] = await Effect.runPromise(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const remotes = makeRemoteOps(fixture.helpers, path);
        const first = yield* makeUpstreamOps(fixture.helpers, path, remotes, () => true);
        const second = yield* makeUpstreamOps(fixture.helpers, path, remotes, () => true);
        yield* first.rememberExplicitFetch("/repo", "origin");
        return yield* Effect.all([
          first.lastFetchForStatus("/repo"),
          first.lastFetchForStatus("/other"),
          second.lastFetchForStatus("/repo"),
        ]);
      }).pipe(Effect.provide(Path.layer)),
    );
    expect(same).toEqual(expect.any(String));
    expect(otherRepo).toBeNull();
    expect(otherTarget).toBeNull();
  });

  it("does not attribute an origin fetch to another upstream", async () => {
    const fixture = gitFixture(cleanStatus);
    const result = await Effect.gen(function* () {
      const path = yield* Path.Path;
      const ops = yield* makeUpstreamOps(
        fixture.helpers,
        path,
        makeRemoteOps(fixture.helpers, path),
        () => true,
      );
      yield* ops.rememberExplicitFetch("/repo", "other");
      return yield* ops.lastFetchForStatus("/repo");
    }).pipe(Effect.provide(Path.layer), Effect.runPromise);
    expect(result).toBeNull();
  });

  it("does not record a refused explicit fetch", async () => {
    const fixture = gitFixture(cleanStatus);
    const details = await Effect.gen(function* () {
      const path = yield* Path.Path;
      const ops = yield* makeGitStatusOps(fixture.helpers, path, "initiating", undefined, {
        skipStatusRemoteRefresh: true,
      });
      yield* ops.fetch("/repo").pipe(Effect.ignore);
      return yield* ops.statusDetails("/repo");
    }).pipe(Effect.provide(Path.layer), Effect.runPromise);
    expect(details.lastFetchAt).toBeNull();
  });

  it("does not report a fetch when the background owner refuses transport", async () => {
    const fixture = gitFixture(cleanStatus);
    const details = await Effect.runPromise(
      statusOps(fixture).pipe(
        Effect.flatMap((ops) => ops.statusDetails("/repo")),
        Effect.provide(Path.layer),
      ),
    );
    expect(details.lastFetchAt).toBeNull();
  });

  it("refuses an absent owner with a typed error instead of an ambient launch", async () => {
    const fixture = gitFixture(cleanStatus);
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const ops = yield* makeGitStatusOps(fixture.helpers, path, "initiating");
        return yield* Effect.flip(ops.fetch("/repo"));
      }).pipe(Effect.provide(Path.layer)),
    );
    expect(isInitiatingTransportUnavailable(error)).toBe(true);
    expect(fixture.launches.some(({ args }) => args.includes("fetch"))).toBe(false);
  });
});

describe("initiating transport validation", () => {
  it("accepts only bounded, unambiguous fetch operands", () => {
    expect(
      validateFetchOperands({ cwd: "/repo", remoteName: "origin", refspecs: [], timeoutMs: 5_000 }),
    ).toEqual({ cwd: "/repo", remoteName: "origin", refspecs: [], timeoutMs: 5_000 });
    for (const input of [
      { cwd: "repo", remoteName: "origin", refspecs: [], timeoutMs: 5_000 },
      { cwd: "/repo", remoteName: "-oProxyCommand", refspecs: [], timeoutMs: 5_000 },
      { cwd: "/repo", remoteName: "origin", refspecs: ["-x"], timeoutMs: 5_000 },
      { cwd: "/repo", remoteName: "origin", refspecs: [], timeoutMs: 0 },
    ]) {
      expect(validateFetchOperands(input)).toBeUndefined();
    }
  });

  it("names every ambient transport variable and refuses them as typed errors", () => {
    expect(
      ambientTransportEnvironment({
        GIT_SSH_COMMAND: "ssh -oProxyCommand=evil",
        GIT_SSH_VARIANT: "plink",
      }),
    ).toEqual(["GIT_SSH_COMMAND", "GIT_SSH_VARIANT"]);
    expect(ambientTransportEnvironment({ PATH: "/usr/bin" })).toEqual([]);
    expect(ambientTransportDenied("/repo", ["GIT_SSH_COMMAND"])).toMatchObject({
      _tag: "GitCommandError",
      detail: expect.stringContaining("GIT_SSH_COMMAND"),
    });
    expect(initiatingTransportUnavailable("pull", "/repo")).toMatchObject({
      _tag: "GitCommandError",
      detail: expect.stringContaining("No ambient transport"),
    });
  });
});
