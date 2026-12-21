import { Effect, Stream } from "effect";
import { vi } from "vitest";

import type { AcpError } from "effect-acp/errors";

import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";

export function createFakeAcpSessionRuntime(): AcpSessionRuntimeShape {
  return {
    handleRequestPermission: vi.fn(() => Effect.void),
    handleElicitation: vi.fn(() => Effect.void),
    handleReadTextFile: vi.fn(() => Effect.void),
    handleWriteTextFile: vi.fn(() => Effect.void),
    handleCreateTerminal: vi.fn(() => Effect.void),
    handleTerminalOutput: vi.fn(() => Effect.void),
    handleTerminalWaitForExit: vi.fn(() => Effect.void),
    handleTerminalKill: vi.fn(() => Effect.void),
    handleTerminalRelease: vi.fn(() => Effect.void),
    handleSessionUpdate: vi.fn(() => Effect.void),
    handleElicitationComplete: vi.fn(() => Effect.void),
    handleUnknownExtRequest: vi.fn(() => Effect.void),
    handleUnknownExtNotification: vi.fn(() => Effect.void),
    handleExtRequest: vi.fn(() => Effect.void),
    handleExtNotification: vi.fn(() => Effect.void),
    start: vi.fn(() =>
      Effect.succeed({
        sessionId: "acp-session-1",
        initializeResult: {} as never,
        sessionSetupResult: {} as never,
        modelConfigId: undefined,
      }),
    ),
    isAlive: Effect.succeed(true),
    takeRawPermissionRequest: vi.fn(() => Effect.undefined),
    getEvents: () => Stream.empty,
    getModeState: Effect.succeed({
      currentModeId: "default",
      availableModes: [{ id: "default", name: "Default" }],
    }),
    getConfigOptions: Effect.succeed([]),
    prompt: vi.fn(() => Effect.succeed({} as never)),
    cancel: Effect.void,
    setMode: vi.fn(() => Effect.succeed({} as never)),
    setConfigOption: vi.fn(() => Effect.succeed({} as never)),
    setModel: vi.fn(() => Effect.void),
    request: vi.fn(() => Effect.succeed({})),
    notify: vi.fn(() => Effect.void),
  };
}

export interface FakeAcpStartAgentCall {
  readonly method: string;
  readonly payload: unknown;
}

type FakeAgentReply = () => Effect.Effect<unknown, AcpError>;

/** Agent side of `makeStartMethods`; every request is recorded in `calls`. */
export function createFakeAcpStartAgent(
  overrides: {
    readonly authenticate?: FakeAgentReply;
    readonly loadSession?: FakeAgentReply;
    readonly resumeSession?: FakeAgentReply;
  } = {},
) {
  const calls: Array<FakeAcpStartAgentCall> = [];
  const record =
    (method: string, reply: FakeAgentReply) =>
    (payload: unknown): Effect.Effect<never, AcpError> =>
      Effect.suspend(() => {
        calls.push({ method, payload });
        return reply() as Effect.Effect<never, AcpError>;
      });
  const succeed = (value: unknown) => () => Effect.succeed(value);
  const agent = {
    initialize: record(
      "initialize",
      succeed({ protocolVersion: 1, authMethods: [{ id: "oauth-personal", name: "Google" }] }),
    ),
    authenticate: record("authenticate", overrides.authenticate ?? succeed({})),
    loadSession: record("session/load", overrides.loadSession ?? succeed({})),
    resumeSession: record("session/resume", overrides.resumeSession ?? succeed({})),
    createSession: record("session/new", succeed({ sessionId: "new-session" })),
  };
  return { agent, calls };
}
