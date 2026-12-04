import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PtyProcess } from "../Services/PTY.ts";
import type { ProcessLifecycleContext } from "./Manager.process-lifecycle.ts";
import type { TerminalSessionState } from "./Manager.types.ts";

const spawnTerminalPty = vi.hoisted(() => vi.fn());
vi.mock("./Manager.shell.direct.host.ts", () => ({ spawnTerminalPty }));

import { successfulTransportOutcome, trySpawnWith } from "./Manager.process.spawn.ts";

const session = (
  executionTargetId: string,
  terminalTransportAttempt?: TerminalSessionState["terminalTransportAttempt"],
) => ({ executionTargetId, terminalTransportAttempt }) as TerminalSessionState;

const process = { pid: 3 } as PtyProcess;

describe("terminal transport outcome selection", () => {
  beforeEach(() => spawnTerminalPty.mockReset());

  it("forwards retry evidence to Direct SSH and reports the opened agent path", async () => {
    const process = { pid: 4 } as PtyProcess;
    spawnTerminalPty.mockReturnValue(Effect.succeed(process));
    const retry = { attemptedAgent: true, failureCategory: "network" as const };
    const directSession = {
      ...session("ssh:host=ordinary&transport=direct-ssh", retry),
      threadId: "thread",
      terminalId: "pane",
      cwd: "/repo",
      cols: 80,
      rows: 24,
    } as TerminalSessionState;
    const context = { ptyAdapter: {}, directShellOwners: {} } as unknown as ProcessLifecycleContext;
    const opened = await Effect.runPromise(
      trySpawnWith(
        context,
        directSession,
        [{ shell: "/bin/sh", args: [], dropPathMode: "posix" }],
        {},
      ),
    );
    expect(spawnTerminalPty.mock.calls[0]?.[2]).toMatchObject({
      terminalTransportAttempt: retry,
    });
    expect(opened.process).toBe(process);
    expect(directSession.transportOutcome).toEqual({
      actualTransport: "direct-ssh",
      attemptedAgent: true,
      failureCategory: "network",
    });

    const agentSession = {
      ...directSession,
      executionTargetId: "ssh:host=ordinary&transport=agent",
      terminalTransportAttempt: undefined,
      remoteOwnerRecoveryRequired: true,
    } as unknown as TerminalSessionState;
    const agent = await Effect.runPromise(
      trySpawnWith(
        context,
        agentSession,
        [{ shell: "/bin/sh", args: [], dropPathMode: "posix" }],
        {},
      ),
    );
    expect(agent.process).toBe(process);
    expect(agentSession.transportOutcome).toEqual({
      actualTransport: "agent",
      attemptedAgent: true,
    });
  });

  it("reports the explicit Direct SSH attempt after a successful process spawn", () => {
    expect(
      successfulTransportOutcome(
        session("ssh:host=ordinary&transport=direct-ssh", {
          attemptedAgent: true,
          failureCategory: "network",
        }),
        process,
      ),
    ).toEqual({
      actualTransport: "direct-ssh",
      attemptedAgent: true,
      failureCategory: "network",
    });
  });

  it("reports a successful remote-agent process as agent transport", () => {
    expect(
      successfulTransportOutcome(session("ssh:host=ordinary&transport=agent"), process),
    ).toEqual({ actualTransport: "agent", attemptedAgent: true });
  });

  it("preserves a producer-reported outcome and leaves local shells unclassified", () => {
    const confirmed = { actualTransport: "direct-ssh", attemptedAgent: false } as const;
    expect(
      successfulTransportOutcome(session("ssh:host=ordinary&transport=agent"), {
        ...process,
        transportOutcome: confirmed,
      }),
    ).toBe(confirmed);
    expect(successfulTransportOutcome(session("local"), process)).toBeUndefined();
  });
});
