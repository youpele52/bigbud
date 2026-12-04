import { Effect, Stream } from "effect";
import { describe, expect, it } from "vitest";
import type { GitStatusResult } from "@bigbud/contracts/workspace/git.results.ts";

import { SshOwnerBackground } from "../ssh/sshOwnerBackground.ts";
import { makeGitStatusRead, makeGitStatusRefresh } from "./gitStatusRefresh.ts";

describe("makeGitStatusRefresh", () => {
  it("uses local caches and broadcasters for the explicit local target", async () => {
    const calls: string[] = [];
    const refresh = makeGitStatusRefresh({
      gitManager: {
        invalidateStatus: (cwd) =>
          Effect.sync(() => calls.push(`manager:${cwd}`)).pipe(Effect.asVoid),
      },
      gitStatusBroadcaster: {
        invalidateLocal: (cwd) => Effect.sync(() => calls.push(`local:${cwd}`)).pipe(Effect.asVoid),
        invalidateRemote: (cwd) =>
          Effect.sync(() => calls.push(`remote:${cwd}`)).pipe(Effect.asVoid),
      },
      remoteGitStatusInvalidation: {
        invalidate: ({ cwd, executionTargetId }) =>
          Effect.sync(() => calls.push(`target:${executionTargetId}:${cwd}`)).pipe(Effect.asVoid),
        changes: () => Stream.never,
      },
    });

    await Effect.runPromise(refresh("/local/project", "local"));

    expect(calls).toEqual([
      "manager:/local/project",
      "local:/local/project",
      "remote:/local/project",
    ]);
  });

  it("invalidates only the target-keyed remote stream for remote workspaces", async () => {
    const calls: string[] = [];
    const refresh = makeGitStatusRefresh({
      gitManager: {
        invalidateStatus: (cwd) =>
          Effect.sync(() => calls.push(`manager:${cwd}`)).pipe(Effect.asVoid),
      },
      gitStatusBroadcaster: {
        invalidateLocal: (cwd) => Effect.sync(() => calls.push(`local:${cwd}`)).pipe(Effect.asVoid),
        invalidateRemote: (cwd) =>
          Effect.sync(() => calls.push(`remote:${cwd}`)).pipe(Effect.asVoid),
      },
      remoteGitStatusInvalidation: {
        invalidate: ({ cwd, executionTargetId }) =>
          Effect.sync(() => calls.push(`target:${executionTargetId}:${cwd}`)).pipe(Effect.asVoid),
        changes: () => Stream.never,
      },
    });

    await Effect.runPromise(refresh("/srv/project", "ssh:example"));

    expect(calls).toEqual(["target:ssh:example:/srv/project"]);
  });
});

describe("makeGitStatusRead", () => {
  it("reads a remote status as background owner work and a local one through the manager", async () => {
    const calls: string[] = [];
    const record = (source: string) =>
      Effect.gen(function* () {
        calls.push(`${source}:${yield* SshOwnerBackground}`);
        return {} as GitStatusResult;
      });
    const read = makeGitStatusRead({
      gitManager: { status: () => record("manager") },
      git: { status: () => record("core") },
    });

    await Effect.runPromise(read({ cwd: "/srv/project", executionTargetId: "ssh:example" }));
    await Effect.runPromise(read({ cwd: "/local/project", executionTargetId: "local" }));

    expect(calls).toEqual(["core:true", "manager:false"]);
  });
});
