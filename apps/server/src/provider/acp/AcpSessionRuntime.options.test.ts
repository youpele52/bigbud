import { Effect, Exit, Ref } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it, vi } from "vitest";

import type { AcpSessionModeState } from "./AcpRuntimeModel.ts";
import {
  isAcpAuthenticateTimeoutError,
  makeStartMethods,
  type AcpSessionStartOptions,
  type AcpStartState,
} from "./AcpSessionRuntime.start.ts";
import { resolveAcpSpawnEnv } from "./AcpSessionRuntime.spawnEnv.ts";
import { createFakeAcpStartAgent } from "./AcpSessionRuntime.test.helpers.ts";
import { CURSOR_PARAMETERIZED_MODEL_PICKER_CAPABILITIES } from "../Layers/Cursor/Provider.shared.ts";

const baseOptions: AcpSessionStartOptions = {
  cwd: "/work",
  clientInfo: { name: "bigbud", version: "0.0.0" },
};

const runStart = (
  options: Partial<AcpSessionStartOptions>,
  agentOverrides: Parameters<typeof createFakeAcpStartAgent>[0] = {},
) =>
  Effect.gen(function* () {
    const { agent, calls } = createFakeAcpStartAgent(agentOverrides);
    const stopProcess = vi.fn(() => undefined);
    // Untyped requests are recorded as `raw:<method>`; `initialize` answers like the typed one.
    const raw = {
      request: (method: string, payload: unknown) =>
        Effect.sync(() => {
          calls.push({ method: `raw:${method}`, payload });
          return { protocolVersion: 1, authMethods: [] };
        }),
    };
    const { start } = makeStartMethods(
      {
        options: { ...baseOptions, ...options },
        acp: { agent, raw },
        modeStateRef: yield* Ref.make<AcpSessionModeState | undefined>(undefined),
        configOptionsRef: yield* Ref.make<ReadonlyArray<EffectAcpSchema.SessionConfigOption>>([]),
        startStateRef: yield* Ref.make<AcpStartState>({ _tag: "NotStarted" }),
        stopProcess: Effect.sync(stopProcess),
      },
      (_method, _payload, effect) => effect,
    );
    const exit = yield* Effect.exit(start);
    return { exit, calls, stopProcess };
  }).pipe(Effect.runPromise);

const payloadOf = (calls: ReadonlyArray<{ method: string; payload: unknown }>, method: string) =>
  calls.find((call) => call.method === method)?.payload as Record<string, unknown> | undefined;

const notFound = () => Effect.fail(EffectAcpErrors.AcpRequestError.resourceNotFound("gone"));

describe("resolveAcpSpawnEnv", () => {
  const base = { PATH: "/bin", GEMINI_HOME: "/home/user/.gemini" };

  it("merges over the inherited environment by default", () => {
    expect(resolveAcpSpawnEnv({ FOO: "1" }, undefined, base)).toEqual({ ...base, FOO: "1" });
    expect(resolveAcpSpawnEnv({ FOO: "1" }, "merge", base)).toEqual({ ...base, FOO: "1" });
  });

  it("drops an inherited GEMINI_HOME under replace", () => {
    const env = resolveAcpSpawnEnv({ PATH: "/bin", FOO: "1" }, "replace", base);
    expect(env).toEqual({ PATH: "/bin", FOO: "1" });
    expect(env).not.toHaveProperty("GEMINI_HOME");
  });

  it("inherits as before when no env is given", () => {
    expect(resolveAcpSpawnEnv(undefined, "replace", base)).toBeUndefined();
  });
});

describe("makeStartMethods session options", () => {
  it("sends no _meta and no elicitation capability by default", async () => {
    const { calls } = await runStart({});
    expect(payloadOf(calls, "session/new")).not.toHaveProperty("_meta");
    const init = payloadOf(calls, "initialize");
    expect(init?.clientCapabilities).not.toHaveProperty("elicitation");
  });

  it("advertises form elicitation only when configured", async () => {
    const { calls } = await runStart({ clientCapabilities: { elicitation: { form: {} } } });
    const init = payloadOf(calls, "initialize") as { clientCapabilities: unknown };
    expect(init.clientCapabilities).toMatchObject({ elicitation: { form: {} } });
  });

  it("adds _meta on new, load and resume when configured", async () => {
    const meta = { antigravity: { eagerMcpServers: ["bigbud"] } };
    const sessionMeta = vi.fn(() => meta);
    const created = await runStart({ sessionMeta });
    expect(payloadOf(created.calls, "session/new")).toMatchObject({ _meta: meta });
    expect(sessionMeta).toHaveBeenCalledWith(expect.objectContaining({ protocolVersion: 1 }));

    const loaded = await runStart({ sessionMeta, resumeSessionId: "s1" });
    expect(payloadOf(loaded.calls, "session/load")).toMatchObject({ _meta: meta });

    const resumed = await runStart({ sessionMeta, resumeSessionId: "s1", resumeMethod: "resume" });
    expect(payloadOf(resumed.calls, "session/resume")).toMatchObject({ _meta: meta });
  });

  it("omits _meta when the builder returns undefined", async () => {
    const { calls } = await runStart({ sessionMeta: () => undefined });
    expect(payloadOf(calls, "session/new")).not.toHaveProperty("_meta");
  });

  it("reopens with session/load by default and session/resume when asked", async () => {
    const loaded = await runStart({ resumeSessionId: "s1" });
    expect(loaded.calls.map((call) => call.method)).toEqual(["initialize", "session/load"]);

    const resumed = await runStart({ resumeSessionId: "s1", resumeMethod: "resume" });
    expect(resumed.calls.map((call) => call.method)).toEqual(["initialize", "session/resume"]);
    expect(Exit.isSuccess(resumed.exit) && resumed.exit.value.sessionId).toBe("s1");
  });

  it("creates a new session after a failed reopen by default", async () => {
    const { calls, exit } = await runStart({ resumeSessionId: "s1" }, { loadSession: notFound });
    expect(calls.map((call) => call.method)).toEqual(["initialize", "session/load", "session/new"]);
    expect(Exit.isSuccess(exit) && exit.value.sessionId).toBe("new-session");
  });

  it("returns the ACP error after a failed reopen under the fail policy", async () => {
    const { calls, exit } = await runStart(
      { resumeSessionId: "s1", resumeMethod: "resume", resumeFailurePolicy: "fail" },
      { resumeSession: notFound },
    );
    expect(calls.map((call) => call.method)).toEqual(["initialize", "session/resume"]);
    expect(Exit.isFailure(exit)).toBe(true);
    const error = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
    expect(error).toMatchObject({ error: { _tag: "AcpRequestError", code: -32002 } });
  });
});

describe("makeStartMethods authenticate timeout", () => {
  it("fails with a typed error and stops the process when authenticate hangs", async () => {
    const { exit, calls, stopProcess } = await runStart(
      { authMethodId: "oauth-personal", authenticateTimeout: "20 millis" },
      { authenticate: () => Effect.never },
    );
    expect(stopProcess).toHaveBeenCalledTimes(1);
    expect(calls.map((call) => call.method)).toEqual(["initialize", "authenticate"]);
    const reason = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
    const error = reason && "error" in reason ? (reason.error as EffectAcpErrors.AcpError) : null;
    expect(error && isAcpAuthenticateTimeoutError(error)).toBe(true);
  });

  it("does not stop the process when authenticate answers in time", async () => {
    const { exit, stopProcess } = await runStart({
      authMethodId: "oauth-personal",
      authenticateTimeout: "1 second",
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(stopProcess).not.toHaveBeenCalled();
  });
});

describe("makeStartMethods ACP subagents opt-in (plan Phase 4 step 1)", () => {
  it("keeps Cursor's initialize payload byte-identical and on the typed path", async () => {
    const { calls } = await runStart({
      clientCapabilities: { ...CURSOR_PARAMETERIZED_MODEL_PICKER_CAPABILITIES },
    });
    expect(calls.map((call) => call.method)).toEqual(["initialize", "session/new"]);
    expect(JSON.stringify(payloadOf(calls, "initialize"))).toBe(
      '{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},' +
        '"terminal":false,"_meta":{"parameterizedModelPicker":true}},' +
        '"clientInfo":{"name":"bigbud","version":"0.0.0"}}',
    );
  });

  it("sends an opted-in initialize untyped so subagents survives encoding", async () => {
    const { calls, exit } = await runStart({
      clientCapabilities: { elicitation: { form: {} }, subagents: {} },
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(calls.map((call) => call.method)).toEqual(["raw:initialize", "session/new"]);
    expect(payloadOf(calls, "raw:initialize")).toEqual({
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        elicitation: { form: {} },
        subagents: {},
      },
      clientInfo: { name: "bigbud", version: "0.0.0" },
    });
  });
});
