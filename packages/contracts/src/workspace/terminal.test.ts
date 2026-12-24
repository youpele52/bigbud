import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { WsTerminalOpenRpc } from "../server/rpc.core";
import {
  DEFAULT_TERMINAL_ID,
  LOCAL_EXECUTION_TARGET_ID,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRuntimeLeaseError,
  TerminalSessionSnapshot,
  TerminalThreadInput,
  TerminalWriteInput,
} from "./terminal";

function decodeSync<S extends Schema.Top>(schema: S, input: unknown): Schema.Schema.Type<S> {
  return Schema.decodeUnknownSync(schema as never)(input) as Schema.Schema.Type<S>;
}

function decodes<S extends Schema.Top>(schema: S, input: unknown): boolean {
  try {
    Schema.decodeUnknownSync(schema as never)(input);
    return true;
  } catch {
    return false;
  }
}

describe("TerminalOpenInput", () => {
  it("accepts valid open input", () => {
    expect(
      decodes(TerminalOpenInput, {
        threadId: "thread-1",
        cwd: "/tmp/project",
        cols: 120,
        rows: 40,
      }),
    ).toBe(true);
  });

  it("accepts compact terminal dimensions", () => {
    expect(
      decodes(TerminalOpenInput, {
        threadId: "thread-1",
        cwd: "/tmp/project",
        cols: 1,
        rows: 1,
      }),
    ).toBe(true);
  });

  it("rejects invalid bounds", () => {
    expect(
      decodes(TerminalOpenInput, {
        threadId: "thread-1",
        cwd: "/tmp/project",
        cols: 1001,
        rows: 501,
      }),
    ).toBe(false);
  });

  it("defaults terminalId when missing", () => {
    const parsed = decodeSync(TerminalOpenInput, {
      threadId: "thread-1",
      cwd: "/tmp/project",
      cols: 100,
      rows: 24,
    });
    expect(parsed.terminalId).toBe(DEFAULT_TERMINAL_ID);
  });

  it("accepts optional env overrides", () => {
    const parsed = decodeSync(TerminalOpenInput, {
      threadId: "thread-1",
      cwd: "/tmp/project",
      worktreePath: "/tmp/project/.t3/worktrees/feature-a",
      cols: 100,
      rows: 24,
      env: {
        BIGBUD_PROJECT_ROOT: "/tmp/project",
        CUSTOM_FLAG: "1",
      },
    });
    expect(parsed.env).toMatchObject({
      BIGBUD_PROJECT_ROOT: "/tmp/project",
      CUSTOM_FLAG: "1",
    });
    expect(parsed.worktreePath).toBe("/tmp/project/.t3/worktrees/feature-a");
  });

  it("accepts execution target ids", () => {
    const parsed = decodeSync(TerminalOpenInput, {
      threadId: "thread-1",
      executionTargetId: "ssh:prod",
      cwd: "/tmp/project",
      cols: 100,
      rows: 24,
    });
    expect(parsed.executionTargetId).toBe("ssh:prod");
  });

  it("rejects invalid env keys", () => {
    expect(
      decodes(TerminalOpenInput, {
        threadId: "thread-1",
        cwd: "/tmp/project",
        cols: 100,
        rows: 24,
        env: {
          "bad-key": "1",
        },
      }),
    ).toBe(false);
  });
});

describe("TerminalWriteInput", () => {
  it("accepts non-empty data", () => {
    expect(
      decodes(TerminalWriteInput, {
        threadId: "thread-1",
        data: "echo hello\n",
      }),
    ).toBe(true);
  });

  it("rejects empty data", () => {
    expect(
      decodes(TerminalWriteInput, {
        threadId: "thread-1",
        data: "",
      }),
    ).toBe(false);
  });
});

describe("TerminalThreadInput", () => {
  it("trims thread ids", () => {
    const parsed = decodeSync(TerminalThreadInput, { threadId: " thread-1 " });
    expect(parsed.threadId).toBe("thread-1");
  });
});

describe("TerminalResizeInput", () => {
  it("accepts valid size", () => {
    expect(
      decodes(TerminalResizeInput, {
        threadId: "thread-1",
        cols: 80,
        rows: 24,
      }),
    ).toBe(true);
  });
});

describe("TerminalClearInput", () => {
  it("defaults terminal id", () => {
    const parsed = decodeSync(TerminalClearInput, {
      threadId: "thread-1",
    });
    expect(parsed.terminalId).toBe(DEFAULT_TERMINAL_ID);
  });
});

describe("TerminalCloseInput", () => {
  it("accepts optional deleteHistory", () => {
    expect(
      decodes(TerminalCloseInput, {
        threadId: "thread-1",
        deleteHistory: true,
      }),
    ).toBe(true);
  });
});

describe("TerminalSessionSnapshot", () => {
  it.each(["historyTruncated", "historyUnavailable", "historyTrimmed"])(
    "retains explicit %s across decoding",
    (reason) => {
      const decoded = decodeSync(TerminalSessionSnapshot, {
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        dropPathMode: "posix",
        cwd: "/project",
        worktreePath: null,
        status: "running",
        pid: 1234,
        history: "",
        [reason]: true,
        exitCode: null,
        exitSignal: null,
        updatedAt: "2026-10-17T00:00:00.000Z",
      });
      expect(decoded).toHaveProperty(reason, true);
    },
  );
  it("keeps historyTrimmed optional for snapshots from older servers", () => {
    const decoded = decodeSync(TerminalSessionSnapshot, {
      threadId: "thread-1",
      terminalId: DEFAULT_TERMINAL_ID,
      dropPathMode: "posix",
      cwd: "/project",
      worktreePath: null,
      status: "running",
      pid: 1234,
      history: "tail\n",
      exitCode: null,
      exitSignal: null,
      updatedAt: "2026-10-17T00:00:00.000Z",
    });
    expect(decoded).not.toHaveProperty("historyTrimmed");
  });
  it.each([
    { actualTransport: "direct-ssh", attemptedAgent: false },
    {
      actualTransport: "direct-ssh",
      attemptedAgent: true,
      failureCategory: "host-key",
    },
    { actualTransport: "agent", attemptedAgent: true },
  ])("retains observed transport outcome $actualTransport/$attemptedAgent", (transportOutcome) => {
    const decoded = decodeSync(TerminalSessionSnapshot, {
      threadId: "thread-1",
      terminalId: DEFAULT_TERMINAL_ID,
      dropPathMode: "posix",
      cwd: "/project",
      worktreePath: null,
      status: "running",
      pid: 1234,
      history: "",
      transportOutcome,
      exitCode: null,
      exitSignal: null,
      updatedAt: "2026-10-17T00:00:00.000Z",
    });
    expect(decoded.transportOutcome).toEqual(transportOutcome);
  });
  it("requires a safe failure category when Direct SSH follows an agent attempt", () => {
    expect(() =>
      decodeSync(TerminalSessionSnapshot, {
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        dropPathMode: "posix",
        cwd: "/project",
        worktreePath: null,
        status: "running",
        pid: 1234,
        history: "",
        transportOutcome: { actualTransport: "direct-ssh", attemptedAgent: true },
        exitCode: null,
        exitSignal: null,
        updatedAt: "2026-10-17T00:00:00.000Z",
      }),
    ).toThrow();
  });
  it("accepts running snapshots", () => {
    expect(
      decodes(TerminalSessionSnapshot, {
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        executionTargetId: LOCAL_EXECUTION_TARGET_ID,
        dropPathMode: "posix",
        cwd: "/tmp/project",
        worktreePath: null,
        status: "running",
        pid: 1234,
        runtimeGeneration: "run-1",
        history: "hello\n",
        exitCode: null,
        exitSignal: null,
        updatedAt: new Date().toISOString(),
      }),
    ).toBe(true);
  });
});

describe("TerminalEvent", () => {
  it("accepts output events", () => {
    expect(
      decodes(TerminalEvent, {
        type: "output",
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        createdAt: new Date().toISOString(),
        data: "line\n",
      }),
    ).toBe(true);
  });

  it("accepts exited events", () => {
    expect(
      decodes(TerminalEvent, {
        type: "exited",
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        createdAt: new Date().toISOString(),
        runtimeGeneration: "run-1",
        exitCode: 0,
        exitSignal: null,
      }),
    ).toBe(true);
  });

  it("accepts activity events", () => {
    expect(
      decodes(TerminalEvent, {
        type: "activity",
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        createdAt: new Date().toISOString(),
        hasRunningSubprocess: true,
      }),
    ).toBe(true);
    const unknown = { type: "activity", threadId: "t", terminalId: DEFAULT_TERMINAL_ID };
    const base = { ...unknown, createdAt: new Date().toISOString(), hasRunningSubprocess: false };
    expect(decodes(TerminalEvent, { ...base, subprocessKnown: false })).toBe(true);
    expect(decodes(TerminalEvent, { ...base, subprocessKnown: "no" })).toBe(false);
  });

  it("accepts a cleared terminal agent identity", () => {
    expect(
      decodes(TerminalEvent, {
        type: "agentIdentity",
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        createdAt: new Date().toISOString(),
        runtimeGeneration: "run-1",
        provider: null,
      }),
    ).toBe(true);
  });

  it("accepts started events with snapshot worktree metadata", () => {
    expect(
      decodes(TerminalEvent, {
        type: "started",
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        createdAt: new Date().toISOString(),
        snapshot: {
          threadId: "thread-1",
          terminalId: DEFAULT_TERMINAL_ID,
          dropPathMode: "posix",
          cwd: "/tmp/project/.t3/worktrees/feature-a",
          worktreePath: "/tmp/project/.t3/worktrees/feature-a",
          status: "running",
          pid: 1234,
          runtimeGeneration: "run-1",
          history: "",
          exitCode: null,
          exitSignal: null,
          updatedAt: new Date().toISOString(),
        },
      }),
    ).toBe(true);
  });
});

describe("TerminalError RPC codec", () => {
  it("round-trips a safe runtime lease reason without exposing an internal cause", () => {
    const internal = new TerminalRuntimeLeaseError({
      cwd: "/srv/project",
      reason: "storageFull",
    });
    const encoded = Schema.encodeUnknownSync(WsTerminalOpenRpc.errorSchema)(internal);
    const decoded = decodeSync(WsTerminalOpenRpc.errorSchema, encoded);

    expect(encoded).not.toHaveProperty("cause");
    expect(decoded).toBeInstanceOf(TerminalRuntimeLeaseError);
    if (decoded._tag !== "TerminalRuntimeLeaseError") throw new Error("unexpected error tag");
    expect(decoded.reason).toBe("storageFull");
    expect(decoded.message).toBe("Failed to reserve terminal runtime lease for: /srv/project");
  });
});
