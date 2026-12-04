import { Effect, Scope } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SshOwnerBackground } from "../ssh/sshOwnerBackground.ts";
import type { WsRpcContext } from "./wsRpcContext.ts";
import { makeWsRpcWorktreeHandlers } from "./wsRpcHandlers.worktrees.ts";

const direct = "ssh:host=dev-1&auth=password&transport=direct-ssh";

beforeEach(() => vi.stubEnv("BIGBUD_REMOTE_AGENT_TRANSPORT", "agent"));
afterEach(() => vi.unstubAllEnvs());

describe("worktrees.list", () => {
  it("reads a remote inventory as background owner work", async () => {
    const background: boolean[] = [];
    const context = {
      git: {
        isInsideWorkTree: () =>
          Effect.gen(function* () {
            background.push(yield* SshOwnerBackground);
            return true;
          }),
        execute: () =>
          Effect.gen(function* () {
            background.push(yield* SshOwnerBackground);
            return {
              code: 0,
              stdout: "worktree /srv/repo\nHEAD abc\nbranch refs/heads/main\n\n",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }),
      },
    } as unknown as WsRpcContext;
    const scope = await Effect.runPromise(Scope.make());
    const handlers = makeWsRpcWorktreeHandlers(context, scope);

    const listing = await Effect.runPromise(
      handlers["worktrees.list"]({ cwd: "/srv/repo", executionTargetId: direct }),
    );

    expect(listing.checkoutPath).toBe("/srv/repo");
    expect(background.length).toBeGreaterThan(0);
    expect(background.every(Boolean)).toBe(true);
  });
});
