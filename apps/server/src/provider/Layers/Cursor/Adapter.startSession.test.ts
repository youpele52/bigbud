import { ThreadId } from "@bigbud/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";
import { vi } from "vitest";

import { createFakeAcpSessionRuntime } from "../../acp/AcpSessionRuntime.test.helpers.ts";
import { makeAcpStartSessionTestDeps } from "../AcpAdapter.startSession.test.helpers.ts";
import type { CursorSessionContext } from "./Adapter.helpers.ts";
import { makeStartSessionEffect } from "./Adapter.startSession.ts";
import { sshOwnerErrorMessage } from "../../../ssh/sshOwnerErrorMessages.ts";

const capturedAcpInputs: Array<{
  readonly cwd?: string;
  readonly spawnCwd?: string;
  readonly clientCapabilities?: unknown;
  readonly mcpServers?: ReadonlyArray<{
    readonly name: string;
    readonly args?: ReadonlyArray<string>;
  }>;
}> = [];

vi.mock("../../acp/CursorAcpSupport.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../acp/CursorAcpSupport.ts")>();
  return {
    ...original,
    makeCursorAcpRuntime: (input: Parameters<typeof original.makeCursorAcpRuntime>[0]) => {
      capturedAcpInputs.push(input);
      return Effect.succeed(createFakeAcpSessionRuntime());
    },
  };
});

const THREAD_ID = ThreadId.makeUnsafe("thread-cursor-orchestration");

describe("CursorAdapter startSession orchestration wiring", () => {
  it.effect("starts ACP sessions with the thread orchestration MCP", () =>
    Effect.gen(function* () {
      capturedAcpInputs.length = 0;
      const sessions = new Map<ThreadId, CursorSessionContext>();
      const notificationScope = yield* Scope.make();
      yield* makeStartSessionEffect(
        {
          ...makeAcpStartSessionTestDeps({
            stateDir: "/tmp/bigbud-cursor-session",
            sessions,
          }),
          notificationScope,
          getCursorSettings: () => Effect.succeed({ binaryPath: "agent", apiEndpoint: "" }),
        },
        {
          threadId: THREAD_ID,
          provider: "cursor",
          cwd: "/tmp/cursor-project",
          runtimeMode: "approval-required",
          sessionEpoch: 42,
        },
      ).pipe(
        Effect.flatMap(() =>
          Effect.sync(() => {
            const acpInput = capturedAcpInputs.at(-1);
            assert.deepStrictEqual(
              acpInput?.mcpServers?.map((server) => server.name),
              ["bigbud_orchestration"],
            );
            assert.strictEqual(sessions.get(THREAD_ID)?.sessionEpoch, 42);
          }),
        ),
        Effect.scoped,
      );
      yield* Effect.promise(
        () => sessions.get(THREAD_ID)?.orchestrationBridgeCleanup?.() ?? Promise.resolve(),
      );
      yield* Effect.ignore(Scope.close(notificationScope, Exit.void));
    }),
  );

  it.effect("preflights remote workspace capabilities before starting ACP", () =>
    Effect.gen(function* () {
      capturedAcpInputs.length = 0;
      const opened: string[] = [];
      const sessions = new Map<ThreadId, CursorSessionContext>();
      const notificationScope = yield* Scope.make();
      const deps = makeAcpStartSessionTestDeps({
        stateDir: "/tmp/bigbud-cursor-remote-session",
        sessions,
      });
      yield* makeStartSessionEffect(
        {
          ...deps,
          notificationScope,
          remoteAgentPtyResolver: {
            resolveWorkspace: async () =>
              ({
                openWorkspace: async (_handle: string, root: string) => {
                  opened.push(root);
                  return {};
                },
              }) as never,
            resolvePty: async () => ({}) as never,
          },
          getCursorSettings: () => Effect.succeed({ binaryPath: "agent", apiEndpoint: "" }),
        },
        {
          threadId: THREAD_ID,
          provider: "cursor",
          cwd: "/srv/cursor-project",
          runtimeMode: "approval-required",
          providerRuntimeExecutionTargetId: "local",
          workspaceExecutionTargetId: "ssh:devbox",
        },
      ).pipe(Effect.scoped);

      const acpInput = capturedAcpInputs.at(-1);
      assert.deepStrictEqual(opened, ["/srv/cursor-project"]);
      assert.notStrictEqual(acpInput?.cwd, "/srv/cursor-project");
      assert.strictEqual(acpInput?.cwd, acpInput?.spawnCwd);
      assert.deepStrictEqual(acpInput?.clientCapabilities, {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true,
      });
      yield* Effect.promise(
        () => sessions.get(THREAD_ID)?.orchestrationBridgeCleanup?.() ?? Promise.resolve(),
      );
      yield* Effect.ignore(Scope.close(notificationScope, Exit.void));
    }),
  );

  it.effect("keeps Direct SSH on the SSH owner even when the agent PTY resolver is available", () =>
    Effect.gen(function* () {
      capturedAcpInputs.length = 0;
      const threadId = ThreadId.makeUnsafe("thread-cursor-direct-ssh");
      const sessions = new Map<ThreadId, CursorSessionContext>();
      const notificationScope = yield* Scope.make();
      const deps = makeAcpStartSessionTestDeps({
        stateDir: "/tmp/bigbud-cursor-direct-ssh-session",
        sessions,
      });

      const exit = yield* makeStartSessionEffect(
        {
          ...deps,
          notificationScope,
          remoteAgentPtyResolver: {
            resolveWorkspace: async () => {
              throw new Error("Direct SSH must not resolve the remote agent workspace");
            },
            resolvePty: async () => {
              throw new Error("Direct SSH must not resolve the remote agent PTY");
            },
          },
          getCursorSettings: () => Effect.succeed({ binaryPath: "agent", apiEndpoint: "" }),
        },
        {
          threadId,
          provider: "cursor",
          cwd: "/srv/cursor-project",
          runtimeMode: "approval-required",
          providerRuntimeExecutionTargetId: "local",
          workspaceExecutionTargetId: "ssh:host=devbox&transport=direct-ssh",
        },
      ).pipe(Effect.scoped, Effect.exit);

      // W7: Direct SSH workspaces bind only through the Rust SSH owner. Without an owner the
      // start is refused before any ACP runtime is created; it never falls back to the agent PTY.
      assert.isTrue(Exit.isFailure(exit));
      // Owner errors carry plain text (the typed code is not in the message).
      assert.include(
        String(Exit.isFailure(exit) ? exit.cause : ""),
        sshOwnerErrorMessage("ownerUnavailable"),
      );
      assert.strictEqual(capturedAcpInputs.length, 0);
      assert.strictEqual(sessions.has(threadId), false);
      yield* Effect.ignore(Scope.close(notificationScope, Exit.void));
    }),
  );
});
