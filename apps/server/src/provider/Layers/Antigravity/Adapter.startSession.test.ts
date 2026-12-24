import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { type ThreadId } from "@bigbud/contracts";
import { Cause, Effect, Exit, Schema, Scope } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { classifyTurnStartFailure } from "../../../orchestration/Layers/ProviderTurnFailureClassification.ts";
import { ProviderAdapterProcessError } from "../../Errors.ts";
import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import {
  ANTIGRAVITY_SIGN_IN_INSTRUCTION,
  buildAntigravityAcpRuntimeOptions,
  type AntigravityAcpRuntimeInput,
} from "../../acp/AntigravityAcpSupport.ts";
import { makeAcpStartSessionTestDeps } from "../AcpAdapter.startSession.test.helpers.ts";
import {
  ANTIGRAVITY_RESUME_FAILED_DETAIL,
  type AntigravitySessionContext,
} from "./Adapter.helpers.ts";
import { makeAntigravityStartSessionEffect } from "./Adapter.startSession.ts";
import {
  AGY_THREAD,
  fakeAgyProvider,
  makeAgyContext,
  makeAgyRuntime,
} from "./Adapter.test.helpers.ts";

const captured: Array<AntigravityAcpRuntimeInput> = [];
let nextRuntime: () => AcpSessionRuntimeShape = () => makeAgyRuntime();

vi.mock("../../acp/AntigravityAcpSupport.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../acp/AntigravityAcpSupport.ts")>();
  return {
    ...original,
    makeAntigravityAcpRuntime: (input: AntigravityAcpRuntimeInput) => {
      captured.push(input);
      return Effect.succeed(nextRuntime());
    },
  };
});

const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bigbud-agy-start-"));
afterAll(() => NodeFS.rmSync(stateDir, { recursive: true, force: true }));
const INIT = {
  protocolVersion: 1,
  agentInfo: { name: "Antigravity ACP Server", version: "1.6.1" },
};

function run(
  input: Partial<Parameters<typeof makeAntigravityStartSessionEffect>[1]> = {},
  options: { readonly sessions?: Map<ThreadId, AntigravitySessionContext> } = {},
) {
  const sessions = options.sessions ?? new Map<ThreadId, AntigravitySessionContext>();
  const { provider, signIns } = fakeAgyProvider();
  const stopSessionInternal = vi.fn((ctx: AntigravitySessionContext) =>
    Effect.sync(() => {
      ctx.stopped = true;
      sessions.delete(ctx.threadId);
    }),
  );
  const prepareProfile = vi.fn(() => Effect.void);
  const effect = Effect.gen(function* () {
    const notificationScope = yield* Scope.make();
    const exit = yield* Effect.exit(
      makeAntigravityStartSessionEffect(
        {
          ...makeAcpStartSessionTestDeps({ stateDir, sessions }),
          profileDirectory: NodePath.join(stateDir, "profile"),
          notificationScope,
          stopSessionInternal,
          getSettings: () => Effect.succeed({ enabled: true, binaryPath: "agy" }),
          prepareProfile,
          provider,
        },
        {
          threadId: AGY_THREAD,
          provider: "antigravity",
          cwd: "/tmp/agy-project",
          runtimeMode: "approval-required",
          ...input,
        },
      ).pipe(Effect.scoped),
    );
    for (const ctx of sessions.values())
      yield* Effect.promise(() => ctx.orchestrationBridgeCleanup?.() ?? Promise.resolve());
    yield* Scope.close(notificationScope, Exit.void);
    return exit;
  });
  return Effect.runPromise(effect).then((exit) => ({
    exit,
    sessions,
    signIns,
    provider,
    stopSessionInternal,
    prepareProfile,
  }));
}

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;

beforeEach(() => {
  captured.length = 0;
  nextRuntime = () => makeAgyRuntime();
});

describe("Antigravity startSession", () => {
  it("refuses a remote target before preparing or spawning anything", async () => {
    const { exit, prepareProfile } = await run({
      providerRuntimeExecutionTargetId: "local",
      workspaceExecutionTargetId: "ssh:devbox",
    });
    expect(Exit.isFailure(exit)).toBe(true);
    expect(String(failureOf(exit))).toMatch(/remote targets are not supported/);
    expect(captured).toHaveLength(0);
    expect(prepareProfile).not.toHaveBeenCalled();
  });

  it("sends the orchestration MCP server and eager _meta on new and on resume", async () => {
    const first = await run();
    expect(Exit.isSuccess(first.exit)).toBe(true);
    const resumed = await run({ resumeCursor: { schemaVersion: 1, sessionId: "native-9" } });
    expect(Exit.isSuccess(resumed.exit)).toBe(true);
    for (const input of captured) {
      expect(input.mcpServers?.map((server) => server.name)).toEqual(["bigbud_orchestration"]);
      expect(input.onElicitation).toBeTypeOf("function");
      const { childProcessSpawner: _spawner, ...rest } = input;
      const options = buildAntigravityAcpRuntimeOptions(rest);
      expect(options.sessionMeta?.(INIT as EffectAcpSchema.InitializeResponse)).toEqual({
        antigravity: { eagerMcpServers: ["bigbud_orchestration"] },
      });
      expect(options.resumeMethod).toBe("resume");
      expect(options.resumeFailurePolicy).toBe("fail");
      expect(options.spawn.envMode).toBe("replace");
    }
    expect(captured[1]?.resumeSessionId).toBe("native-9");
    const session = resumed.sessions.get(AGY_THREAD)?.session;
    expect(session?.resumeCursor).toEqual({ schemaVersion: 1, sessionId: "acp-session-1" });
    expect(resumed.sessions.get(AGY_THREAD)?.awaitingFirstPrompt).toBe(true);
    expect(resumed.provider.observeSessionConfigOptions).toHaveBeenCalled();
  });

  it("stops the process it still owns for the thread before resuming", async () => {
    const sessions = new Map<ThreadId, AntigravitySessionContext>();
    const existing = makeAgyContext(makeAgyRuntime());
    sessions.set(AGY_THREAD, existing);
    const { stopSessionInternal } = await run(
      { resumeCursor: { schemaVersion: 1, sessionId: "native-1" } },
      { sessions },
    );
    expect(stopSessionInternal).toHaveBeenCalledWith(existing);
  });

  it("returns a resume failure as session-dead instead of creating a new session", async () => {
    nextRuntime = () =>
      makeAgyRuntime({
        start: () =>
          Effect.fail(
            new EffectAcpErrors.AcpRequestError({
              code: -32603,
              errorMessage: "Failed to read session native-9; retry, or load it with session/load",
            }),
          ),
      });
    const { exit, sessions } = await run({
      resumeCursor: { schemaVersion: 1, sessionId: "native-9" },
    });
    const error = failureOf(exit);
    expect(Schema.is(ProviderAdapterProcessError)(error)).toBe(true);
    expect((error as ProviderAdapterProcessError).failureClass).toBe("session-dead");
    expect((error as ProviderAdapterProcessError).detail).toContain(
      ANTIGRAVITY_RESUME_FAILED_DETAIL,
    );
    expect(classifyTurnStartFailure(error)).toBe("session-dead");
    expect(sessions.size).toBe(0);
  });

  it("returns a sign-in error as auth-or-quota and marks the provider signed out", async () => {
    nextRuntime = () =>
      makeAgyRuntime({
        start: () =>
          Effect.fail(
            new EffectAcpErrors.AcpRequestError({
              code: -32000,
              errorMessage: "Authentication required",
            }),
          ),
      });
    const { exit, signIns } = await run({
      resumeCursor: { schemaVersion: 1, sessionId: "native-9" },
    });
    const error = failureOf(exit) as ProviderAdapterProcessError;
    expect(error.failureClass).toBe("auth-or-quota");
    expect(error.detail).toBe(ANTIGRAVITY_SIGN_IN_INSTRUCTION);
    expect(classifyTurnStartFailure(error)).toBe("auth-or-quota");
    expect(signIns.count).toBe(1);
  });

  it("selects native default at start and reports the agent's real model", async () => {
    const setConfigOption = vi.fn(() => Effect.succeed({} as never));
    nextRuntime = () =>
      makeAgyRuntime({
        getModeState: Effect.succeed({
          currentModeId: "plan",
          availableModes: [
            { id: "default", name: "Default" },
            { id: "plan", name: "Plan" },
          ],
        }),
        setConfigOption,
      });
    const { exit, sessions } = await run({ runtimeMode: "full-access" });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(setConfigOption).toHaveBeenCalledWith("mode", "default");
    expect(sessions.get(AGY_THREAD)?.session.model).toBe("gemini-helium");
  });
});
