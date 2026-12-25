import {
  ThreadId,
  type OrchestrationThread,
  type OrchestrationCommand,
  type ProviderRuntimeEvent,
} from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, it, expect } from "vitest";
import {
  applyLiveProviderModes,
  recoverPendingMode,
} from "./ProviderCommandReactorHandlers.providerModes.ts";
import {
  agentModeChange,
  ingestAgentMode,
  respondToAgentMode,
} from "./ProviderRuntimeIngestion.processor.modes.ts";
import type { SessionOpServices } from "./ProviderCommandReactorSessionOps.types.ts";

const createdAt = "2026-12-21T11:00:00.000Z";
const id = ThreadId.make("pending-mode");
const original = { mode: { option: "default" } };
const requested = { mode: { option: "acceptEdits" } };
const provider = "claudeAgent";
function fixture(fail = false, downgrade = false) {
  let thread = {
    id,
    modelSelection: { provider, model: "test" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    providerModeSelection: downgrade ? requested : original,
    pendingSelection: downgrade ? original : requested,
    session: {
      threadId: id,
      status: "ready",
      providerName: provider,
      runtimeMode: "approval-required",
      sessionEpoch: 4,
      activeTurnId: null,
    },
    activities: [],
    proposedPlans: [],
    messages: [],
    latestTurn: null,
  } as unknown as OrchestrationThread;
  const commands: OrchestrationCommand[] = [];
  const calls: string[] = [];
  let live = true;
  let epoch = 4;
  let unsupported = false;
  let interrupt: (() => void) | undefined;
  const services = {
    providerService: {
      listSessions: () =>
        Effect.succeed(
          !live
            ? []
            : [
                {
                  threadId: id,
                  provider,
                  status: "ready",
                  sessionEpoch: epoch,
                  runtimeMode: thread.runtimeMode,
                },
              ],
        ),
      stopSession: ({ sessionEpoch }: { sessionEpoch: number }) =>
        Effect.sync(() => {
          calls.push("stop-" + sessionEpoch);
        }),
      setProviderModes: (_active: unknown, { runtimeMode }: { runtimeMode: string }) => {
        calls.push(runtimeMode);
        if (unsupported)
          return Effect.sync(() => {
            interrupt?.();
            return undefined;
          });
        return fail ? Effect.fail(new Error("not confirmed")) : Effect.succeed({ runtimeMode });
      },
    },
    setThreadSession: () => Effect.void,
    resolveThread: () => Effect.succeed(thread),
    orchestrationEngine: {
      dispatch: (command: OrchestrationCommand) =>
        Effect.sync(() => {
          commands.push(command);
          calls.push(command.type);
          if (
            command.type === "thread.provider-modes.confirm" ||
            command.type === "thread.provider-modes.set"
          )
            thread = {
              ...thread,
              pendingSelection:
                command.type === "thread.provider-modes.set"
                  ? (command.pendingSelection ?? null)
                  : null,
              providerModeSelection: command.selection,
              runtimeMode: command.runtimeMode,
            };
          if (command.type === "thread.activity.append")
            thread = {
              ...thread,
              activities: [
                ...thread.activities,
                { ...command.activity, sequence: commands.length },
              ],
            };
          return { sequence: commands.length };
        }),
    },
  } as unknown as SessionOpServices;
  return {
    services,
    commands,
    calls,
    read: () => thread,
    setLive: (value: boolean) => {
      live = value;
    },
    setUnsupported: (beforeResponse?: () => void) => {
      interrupt = beforeResponse;
      unsupported = true;
    },
    recreate: () =>
      Effect.sync(() => {
        live = true;
        unsupported = false;
        epoch++;
        thread = { ...thread, session: { ...thread.session!, sessionEpoch: epoch } };
        return id;
      }),
    request: (option: string, base?: string) => {
      thread = { ...thread, pendingSelection: { mode: base ? { option, base } : { option } } };
    },
    clear: () => {
      thread = { ...thread, pendingSelection: null };
    },
  };
}
const ensure = () => Effect.succeed(id);
const observed = (mode: string, epoch = 4) =>
  ({
    type: "session.configured",
    provider,
    sessionEpoch: epoch,
    eventId: "event",
    createdAt,
    payload: { config: { providerModeId: mode } },
  }) as unknown as ProviderRuntimeEvent;
describe("provider mode confirmation", () => {
  it("retries an interrupted selection before promoting the grant", async () => {
    const f = fixture();
    const result = await Effect.runPromise(
      recoverPendingMode(f.services, f.read(), createdAt, ensure),
    );
    expect(result).toMatchObject({
      pendingSelection: null,
      runtimeMode: "auto-accept-edits",
      providerModeSelection: requested,
    });
    expect(f.commands).toHaveLength(1);
  });
  it("recovers after recreating a missing provider session", async () => {
    const f = fixture();
    f.setLive(false);
    const confirmed = await Effect.runPromise(
      recoverPendingMode(f.services, f.read(), createdAt, f.recreate),
    );
    expect(confirmed).toMatchObject({
      pendingSelection: null,
      providerModeSelection: requested,
      session: { sessionEpoch: 5 },
    });
    expect(f.calls).toEqual(["auto-accept-edits", "thread.provider-modes.confirm"]);
  });
  it("warns, releases the picker and refuses to send if recreation fails", async () => {
    const f = fixture();
    f.setLive(false);
    await expect(
      Effect.runPromise(
        recoverPendingMode(f.services, f.read(), createdAt, () =>
          Effect.die(new Error("startup failed")),
        ),
      ),
    ).rejects.toThrow("startup failed");
    expect(f.read()).toMatchObject({ pendingSelection: null, providerModeSelection: original });
    expect(f.commands[1]).toMatchObject({ activity: { payload: { severity: "warning" } } });
    f.request("plan");
    const retried = await Effect.runPromise(
      recoverPendingMode(f.services, f.read(), createdAt, f.recreate),
    );
    expect(retried?.providerModeSelection?.mode?.option).toBe("plan");
  });
  it.each(["plan", "bypassPermissions"])(
    "rejects an unsupported %s setter and no-op reuse",
    async (option) => {
      const f = fixture();
      f.request(option);
      f.setUnsupported();
      await Effect.runPromise(applyLiveProviderModes(f.services, f.read(), createdAt, ensure));
      expect(f.read()).toMatchObject({
        pendingSelection: null,
        providerModeSelection: original,
        runtimeMode: "approval-required",
      });
      expect(f.commands[1]).toMatchObject({ activity: { payload: { severity: "warning" } } });
    },
  );
  it("does not relaunch with bypass after the pending request was invalidated", async () => {
    const f = fixture();
    f.request("bypassPermissions");
    f.setUnsupported(f.clear);
    await Effect.runPromise(applyLiveProviderModes(f.services, f.read(), createdAt, f.recreate));
    expect(f.read()).toMatchObject({
      pendingSelection: null,
      runtimeMode: "approval-required",
      session: { sessionEpoch: 4 },
    });
    expect(f.commands).toHaveLength(0);
  });
  it.each([
    ["bypassPermissions", undefined],
    ["plan", "bypassPermissions"],
  ])("requires a fresh adapter confirmation after launching %s on %s", async (option, base) => {
    const f = fixture();
    f.request(option, base);
    f.setUnsupported();
    await Effect.runPromise(applyLiveProviderModes(f.services, f.read(), createdAt, f.recreate));
    expect(f.calls).toEqual(["full-access", "full-access", "thread.provider-modes.confirm"]);
    expect(f.read()).toMatchObject({
      pendingSelection: null,
      runtimeMode: "full-access",
      session: { sessionEpoch: 5 },
    });
  });
  it("stops a conflicting escalation and invalidates the pending setter before asking", async () => {
    const f = fixture();
    await Effect.runPromise(ingestAgentMode(f.services, f.read(), observed("bypassPermissions")));
    expect(f.calls).toEqual([
      "stop-4",
      "thread.provider-modes.confirm",
      "thread.session.set",
      "thread.activity.append",
    ]);
    expect(f.commands[0]).toMatchObject({ expected: requested, selection: original });
    expect(f.read()).toMatchObject({ pendingSelection: null, runtimeMode: "approval-required" });
    expect(f.commands[2]).toMatchObject({
      activity: {
        kind: "approval.requested",
        payload: { selection: { mode: { option: "bypassPermissions" } } },
      },
    });
  });
  it("restores the confirmed choice and emits a warning after a rejected switch", async () => {
    const f = fixture(true);
    await Effect.runPromise(applyLiveProviderModes(f.services, f.read(), createdAt, ensure));
    expect(f.read()).toMatchObject({
      pendingSelection: null,
      runtimeMode: "approval-required",
      providerModeSelection: original,
    });
    expect(f.commands[1]).toMatchObject({ activity: { payload: { severity: "warning" } } });
  });
  it("restores the prior confirmed grant after a rejected downgrade", async () => {
    const f = fixture(true, true);
    await Effect.runPromise(applyLiveProviderModes(f.services, f.read(), createdAt, ensure));
    expect(f.read()).toMatchObject({
      pendingSelection: null,
      runtimeMode: "auto-accept-edits",
      providerModeSelection: requested,
    });
    expect(f.commands[1]).toMatchObject({ activity: { payload: { severity: "warning" } } });
  });
  it("stops the exact session before asking when rollback is rejected", async () => {
    const f = fixture(true);
    f.clear();
    await Effect.runPromise(ingestAgentMode(f.services, f.read(), observed("acceptEdits")));
    expect(f.calls).toEqual([
      "approval-required",
      "stop-4",
      "thread.session.set",
      "thread.activity.append",
    ]);
    expect(f.read().runtimeMode).toBe("approval-required");
  });
  it("ignores echoes, unknown modes, requested echoes and stale epochs", () => {
    const f = fixture();
    expect(agentModeChange(f.read(), observed("acceptEdits"))).toBeUndefined();
    f.clear();
    for (const event of [observed("default"), observed("unknown"), observed("acceptEdits", 3)])
      expect(agentModeChange(f.read(), event)).toBeUndefined();
    expect(agentModeChange(f.read(), observed("plan"))).toMatchObject({
      higher: false,
      selection: { mode: { option: "plan", base: "default" } },
    });
  });
  it.each(["accept", "decline"] as const)(
    "requires a fresh approval for an agent escalation (%s)",
    async (decision) => {
      const f = fixture();
      f.clear();
      const engine = f.services.orchestrationEngine;
      await Effect.runPromise(ingestAgentMode(f.services, f.read(), observed("acceptEdits")));
      expect(f.read().runtimeMode).toBe("approval-required");
      expect(f.calls).toEqual(["approval-required", "thread.activity.append"]);
      expect(f.commands[0]).toMatchObject({ activity: { kind: "approval.requested" } });
      const respond = (choice: string) =>
        Effect.runPromise(
          respondToAgentMode(engine, f.read(), {
            payload: {
              requestId: "provider-mode:event",
              decision: choice,
              threadId: id,
              createdAt,
            },
          } as never),
        );
      await respond(decision);
      await respond("accept");
      expect(f.read().runtimeMode).toBe("approval-required");
      if (decision === "accept") {
        expect(f.read().pendingSelection).toEqual(requested);
        await Effect.runPromise(applyLiveProviderModes(f.services, f.read(), createdAt, ensure));
        expect(f.calls).toContain("auto-accept-edits");
      } else expect(f.calls).not.toContain("auto-accept-edits");
      expect(f.read().runtimeMode).toBe(
        decision === "accept" ? "auto-accept-edits" : "approval-required",
      );
      expect(f.commands.filter((c) => c.type === "thread.activity.append")).toHaveLength(2);
    },
  );
});
