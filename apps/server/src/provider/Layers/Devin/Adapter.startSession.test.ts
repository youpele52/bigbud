import { ThreadId } from "@bigbud/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";
import { vi } from "vitest";

import { createFakeAcpSessionRuntime } from "../../acp/AcpSessionRuntime.test.helpers.ts";
import { makeAcpStartSessionTestDeps } from "../AcpAdapter.startSession.test.helpers.ts";
import type { DevinSessionContext } from "./Adapter.helpers.ts";
import { makeStartSessionEffect } from "./Adapter.startSession.ts";

const capturedAcpInputs: Array<{
  readonly cwd?: string;
  readonly spawnCwd?: string;
  readonly clientCapabilities?: unknown;
  readonly mcpServers?: ReadonlyArray<{
    readonly name: string;
    readonly args?: ReadonlyArray<string>;
  }>;
}> = [];
const createdRuntimes: Array<ReturnType<typeof createFakeAcpSessionRuntime>> = [];

vi.mock("../../acp/DevinAcpSupport.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../acp/DevinAcpSupport.ts")>();
  return {
    ...original,
    makeDevinAcpRuntime: (input: Parameters<typeof original.makeDevinAcpRuntime>[0]) => {
      capturedAcpInputs.push(input);
      const runtime = createFakeAcpSessionRuntime();
      createdRuntimes.push(runtime);
      return Effect.succeed(runtime);
    },
  };
});

const THREAD_ID = ThreadId.make("thread-devin-orchestration");

describe("DevinAdapter startSession orchestration wiring", () => {
  it.effect("starts ACP sessions with the thread orchestration MCP", () =>
    Effect.gen(function* () {
      capturedAcpInputs.length = 0;
      const sessions = new Map<ThreadId, DevinSessionContext>();
      const notificationScope = yield* Scope.make();
      yield* makeStartSessionEffect(
        {
          ...makeAcpStartSessionTestDeps({
            stateDir: "/tmp/bigbud-devin-session",
            sessions,
          }),
          notificationScope,
          getDevinSettings: () => Effect.succeed({ binaryPath: "devin" }),
        },
        {
          threadId: THREAD_ID,
          provider: "devin",
          cwd: "/tmp/devin-project",
          runtimeMode: "approval-required",
        },
      ).pipe(
        Effect.flatMap(() =>
          Effect.sync(() => {
            const acpInput = capturedAcpInputs.at(-1);
            assert.deepStrictEqual(
              acpInput?.mcpServers?.map((server) => server.name),
              ["bigbud_orchestration"],
            );
            assert.strictEqual(sessions.get(THREAD_ID)?.sessionEpoch, 0);
            // Devin only offers ask_user_question to clients advertising form elicitation; ACP v1
            // subagents are opted in (plan Phase 4 step 1).
            assert.deepStrictEqual(acpInput?.clientCapabilities, {
              elicitation: { form: {} },
              subagents: {},
            });
            assert.deepStrictEqual(
              vi
                .mocked(createdRuntimes.at(-1)!.handleExtRequest)
                .mock.calls.map(([method]) => method),
              ["elicitation/create"],
            );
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

  it.effect("fails before starting ACP when the remote agent lacks PTY support", () =>
    Effect.gen(function* () {
      capturedAcpInputs.length = 0;
      const sessions = new Map<ThreadId, DevinSessionContext>();
      const notificationScope = yield* Scope.make();
      const deps = makeAcpStartSessionTestDeps({
        stateDir: "/tmp/bigbud-devin-remote-session",
        sessions,
      });
      const exit = yield* Effect.exit(
        makeStartSessionEffect(
          {
            ...deps,
            notificationScope,
            remoteAgentPtyResolver: {
              resolveWorkspace: async () => ({ openWorkspace: async () => ({}) }) as never,
              resolvePty: async () => {
                throw new Error("terminal.pty unavailable on linux/arm64");
              },
            },
            getDevinSettings: () => Effect.succeed({ binaryPath: "devin" }),
          },
          {
            threadId: THREAD_ID,
            provider: "devin",
            cwd: "/srv/devin-project",
            runtimeMode: "approval-required",
            providerRuntimeExecutionTargetId: "local",
            workspaceExecutionTargetId: "ssh:devbox",
          },
        ).pipe(Effect.scoped),
      );

      assert.strictEqual(Exit.isFailure(exit), true);
      if (Exit.isFailure(exit)) {
        assert.match(String(exit.cause), /terminal\.pty unavailable on linux\/arm64/);
      }
      assert.strictEqual(capturedAcpInputs.length, 0);
      yield* Effect.ignore(Scope.close(notificationScope, Exit.void));
    }),
  );
});
