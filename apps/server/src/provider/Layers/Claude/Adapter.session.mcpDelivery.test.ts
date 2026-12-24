import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Random } from "effect";
import { vi } from "vitest";

import { ClaudeAdapter } from "../../Services/Claude/Adapter.ts";
import { claudeMcpDelivery } from "./Adapter.mcpDelivery.ts";
import { makeDeterministicRandomService, makeHarness, THREAD_ID } from "./Adapter.test.helpers.ts";

const bridgeCleanups = vi.hoisted(() => ({ prepared: 0, cleaned: 0 }));

// Count real orchestration bridges so failed starts can be checked for leaks.
vi.mock(
  "../../../orchestration-tools/orchestrationMcpBridge.session.ts",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../orchestration-tools/orchestrationMcpBridge.session.ts")
      >();
    return {
      ...actual,
      prepareThreadOrchestrationMcpBridge: async (
        input: Parameters<typeof actual.prepareThreadOrchestrationMcpBridge>[0],
      ) => {
        const bridge = await actual.prepareThreadOrchestrationMcpBridge(input);
        bridgeCleanups.prepared += 1;
        return {
          ...bridge,
          cleanup: async () => {
            bridgeCleanups.cleaned += 1;
            await bridge.cleanup();
          },
        };
      },
    };
  },
);

type VersionResult = { readonly stdout: string } | { readonly error: Error };

/** Runs the production version parser against a fake `claude --version` result. */
function makeVersionProbe(result: VersionResult) {
  const probedBinaries: Array<string> = [];
  const probe = (binary: string, environment?: Readonly<Record<string, string | undefined>>) => {
    probedBinaries.push(binary);
    return claudeMcpDelivery(binary, environment, undefined, async () => {
      if ("error" in result) throw result.error;
      return { stdout: result.stdout };
    });
  };
  return { probe, probedBinaries };
}

const startAndReadDelivery = (
  result: VersionResult,
  sessionInput: { readonly executionTargetId?: string; readonly cwd?: string } = {},
) => {
  const { probe, probedBinaries } = makeVersionProbe(result);
  const harness = makeHarness({ probeMcpDelivery: probe });
  return Effect.gen(function* () {
    const adapter = yield* ClaudeAdapter;
    yield* adapter.startSession({
      threadId: THREAD_ID,
      provider: "claudeAgent",
      runtimeMode: "full-access",
      ...sessionInput,
    });
    const options = harness.getLastCreateQueryInput()?.options;
    yield* adapter.stopSession(THREAD_ID);
    return { options, probedBinaries };
  }).pipe(
    Effect.provideService(Random.Random, makeDeterministicRandomService()),
    Effect.provide(harness.layer),
  );
};

describe("ClaudeAdapter MCP server delivery", () => {
  it.effect("keeps argv delivery for CLIs older than 2.1.326", () =>
    Effect.gen(function* () {
      const { options, probedBinaries } = yield* startAndReadDelivery({
        stdout: "2.1.325 (Claude Code)\n",
      });
      assert.equal(options?.mcpServersDelivery, "argv");
      // The probe must check the same executable the session launches.
      assert.isDefined(options?.pathToClaudeCodeExecutable);
      assert.deepEqual(probedBinaries, [options?.pathToClaudeCodeExecutable]);
    }),
  );

  it.effect("keeps argv delivery for unrecognised version output", () =>
    Effect.gen(function* () {
      const { options } = yield* startAndReadDelivery({ stdout: "claude-wrapper dev build" });
      assert.equal(options?.mcpServersDelivery, "argv");
    }),
  );

  it.effect("keeps argv delivery when the version probe fails", () =>
    Effect.gen(function* () {
      const { options } = yield* startAndReadDelivery({ error: new Error("spawn ENOENT") });
      assert.equal(options?.mcpServersDelivery, "argv");
    }),
  );

  it.effect("uses initialize delivery for 2.1.326 and newer", () =>
    Effect.gen(function* () {
      const exact = yield* startAndReadDelivery({ stdout: "2.1.326 (Claude Code)" });
      assert.equal(exact.options?.mcpServersDelivery, "initialize");
      const newer = yield* startAndReadDelivery({ stdout: "2.2.0" });
      assert.equal(newer.options?.mcpServersDelivery, "initialize");
    }),
  );

  it.effect("applies the probed delivery to remote workspace sessions", () =>
    Effect.gen(function* () {
      const remote = {
        executionTargetId: "ssh:host=devbox&user=root&port=22",
        cwd: "/srv/project",
      };
      const current = yield* startAndReadDelivery({ stdout: "2.1.330 (Claude Code)" }, remote);
      assert.equal(current.options?.cwd?.includes("bigbud-claude-remote-workspace-"), true);
      assert.equal(current.options?.mcpServersDelivery, "initialize");
      const old = yield* startAndReadDelivery({ stdout: "2.1.300 (Claude Code)" }, remote);
      assert.equal(old.options?.mcpServersDelivery, "argv");
    }),
  );

  it.effect("cleans up the bridges and fails the start when the probe rejects", () => {
    const harness = makeHarness({ probeMcpDelivery: () => Promise.reject(new Error("probe")) });
    return Effect.gen(function* () {
      bridgeCleanups.prepared = bridgeCleanups.cleaned = 0;
      const adapter = yield* ClaudeAdapter;
      const exit = yield* adapter
        .startSession({ threadId: THREAD_ID, provider: "claudeAgent", runtimeMode: "full-access" })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      assert.deepEqual(bridgeCleanups, { prepared: 1, cleaned: 1 });
      assert.isUndefined(harness.getLastCreateQueryInput());
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("interrupts a pending probe when bridge setup fails", () => {
    const signals: Array<AbortSignal | undefined> = [];
    const harness = makeHarness({
      // Never settles on its own, so only interruption can abort it.
      probeMcpDelivery: (_binary, _environment, signal) => {
        signals.push(signal);
        return new Promise(() => undefined);
      },
      remoteWorkspaceReadinessProbe: async () => {
        throw new Error("remote workspace readiness timed out");
      },
    });
    return Effect.gen(function* () {
      bridgeCleanups.prepared = bridgeCleanups.cleaned = 0;
      const adapter = yield* ClaudeAdapter;
      const exit = yield* adapter
        .startSession({
          threadId: THREAD_ID,
          provider: "claudeAgent",
          runtimeMode: "full-access",
          executionTargetId: "ssh:host=devbox&user=root&port=22",
          cwd: "/srv/project",
        })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      assert.deepEqual(bridgeCleanups, { prepared: 1, cleaned: 1 });
      assert.equal(signals.length, 1);
      assert.isTrue(signals[0]?.aborted);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });
});
