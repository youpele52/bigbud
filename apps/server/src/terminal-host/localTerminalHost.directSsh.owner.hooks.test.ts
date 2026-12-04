import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { TERMINAL_AGENT_DONE_MARKER } from "@bigbud/contracts/workspace/terminal.activity.ts";
import {
  attachRemoteAgentStatus,
  remoteHookOwnsCompletion,
} from "../terminal/Layers/Manager.agentHooks.remote.ts";
import { makeTerminalWorkSignals } from "../terminal/Layers/Manager.workSignals.ts";
import type { ProcessLifecycleContext } from "../terminal/Layers/Manager.process-lifecycle.ts";
import type { TerminalSessionState } from "../terminal/Layers/Manager.types.ts";
import type { PtyAgentStatus } from "../terminal/Services/PTY.ts";
import type { NativeDirectSshHookPane } from "./localTerminalHost.directSsh.owner.port.ts";
import { input, setup, targetId } from "./localTerminalHost.directSsh.owner.policy.testUtils.ts";

const files = [{ relativePath: "bin/claude", content: Buffer.from("x"), executable: true }];
const ENV_FILE = "/home/t/.bigbud/run/env-p.sh";

function hookPane() {
  const listeners = new Set<(status: PtyAgentStatus) => void>();
  const pane: NativeDirectSshHookPane = {
    envFile: ENV_FILE,
    onStatus: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    release: vi.fn(),
  };
  const emit = (status: PtyAgentStatus) => listeners.forEach((listener) => listener(status));
  return { pane, emit };
}

describe("native direct SSH terminal hooks", () => {
  it("passes the relay env file to the reservation and routes the pane's status", async () => {
    const { pane, emit } = hookPane();
    const hookRelay = vi.fn(async () => pane);
    const f = await setup({ hookRelay });
    const process = await Effect.runPromise(f.native.spawn({ ...input, agentHookFiles: files }));
    expect(hookRelay).toHaveBeenCalledWith(targetId, files);
    expect(f.port.prepareOpen.mock.calls[0]![0].hookEnvFile).toBe(ENV_FILE);
    expect(f.port.open.mock.calls[0]![0].hookEnvFile).toBe(ENV_FILE);
    const seen: PtyAgentStatus[] = [];
    process.onAgentStatus!((status) => seen.push(status));
    emit({ launch: 1, revision: 1, state: "working", completedTurn: 0, provider: "claude" });
    expect(seen).toHaveLength(1);
    expect(pane.release).not.toHaveBeenCalled();
    f.exit();
    expect(pane.release).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "routes a manual marker only without structured ownership (relay: %s)",
    async (available) => {
      const { pane, emit } = hookPane();
      const f = await setup({ hookRelay: async () => (available ? pane : undefined) });
      const process = await Effect.runPromise(f.native.spawn({ ...input, agentHookFiles: files }));
      const session = {
        threadId: "thread",
        terminalId: "pane",
        executionTargetId: targetId,
        runtimeGeneration: "g",
        runtimeEpoch: 1,
        process,
      } as TerminalSessionState;
      const finished = vi.fn(() => Effect.void);
      const sink = { submit: () => Effect.void, agentStatus: () => Effect.void, finished };
      attachRemoteAgentStatus(
        { workSink: sink, runFork: Effect.runFork } as unknown as ProcessLifecycleContext,
        session,
        process,
        1,
      );
      const signals = makeTerminalWorkSignals(sink, Date.now, remoteHookOwnsCompletion);
      emit({ launch: 1, revision: 1, state: "working", completedTurn: 0, provider: "claude" });
      emit({ launch: 1, revision: 2, state: "finished", completedTurn: 1, provider: "claude" });
      await Effect.runPromise(signals.output(session, TERMINAL_AGENT_DONE_MARKER) ?? Effect.void);
      expect(finished).toHaveBeenCalledTimes(1);
      expect(finished).toHaveBeenCalledWith(
        "thread",
        "pane",
        expect.objectContaining(
          available
            ? { agentCompletion: { runtimeGeneration: "g", completionId: "1:1", proof: "turn" } }
            : { source: "agent-hook" },
        ),
      );
      await session.terminalHookClose?.();
    },
  );

  it("keeps the login command unchanged without hook files or a relay", async () => {
    const hookRelay = vi.fn(async () => hookPane().pane);
    const f = await setup({ hookRelay });
    const process = await Effect.runPromise(f.native.spawn(input));
    expect(hookRelay).not.toHaveBeenCalled();
    expect(f.port.prepareOpen.mock.calls[0]![0]).not.toHaveProperty("hookEnvFile");
    expect(process.onAgentStatus).toBeUndefined();

    const plain = await setup();
    await Effect.runPromise(plain.native.spawn({ ...input, agentHookFiles: files }));
    expect(plain.port.prepareOpen.mock.calls[0]![0]).not.toHaveProperty("hookEnvFile");
  });

  it("opens the terminal without hooks when the relay fails, and releases on a failed open", async () => {
    const failing = await setup({ hookRelay: async () => Promise.reject(new Error("relay")) });
    await Effect.runPromise(failing.native.spawn({ ...input, agentHookFiles: files }));
    expect(failing.port.prepareOpen.mock.calls[0]![0]).not.toHaveProperty("hookEnvFile");

    const { pane } = hookPane();
    const f = await setup({ hookRelay: async () => pane });
    f.port.prepareOpen.mockRejectedValueOnce(new Error("owner refused"));
    await expect(
      Effect.runPromise(f.native.spawn({ ...input, agentHookFiles: files })),
    ).rejects.toThrow();
    expect(pane.release).toHaveBeenCalledTimes(1);
  });
});
