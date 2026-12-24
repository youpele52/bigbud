import {
  CommandId,
  ThreadId,
  type OrchestrationThread,
  type OrchestrationCommand,
  type OrchestrationReadModel,
  type ProviderRuntimeEvent,
} from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, it, expect } from "vitest";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import { discoveredModeGroups } from "../../provider/providerModeDiscovery.ts";
import { decideThreadProviderModesCommand } from "../deciderThreads.providerModes.ts";
import { applyLiveProviderModes } from "./ProviderCommandReactorHandlers.providerModes.ts";
import { ingestAgentMode } from "./ProviderRuntimeIngestion.processor.modes.ts";
import type { SessionOpServices } from "./ProviderCommandReactorSessionOps.types.ts";

const createdAt = "2026-12-21T11:00:00.000Z";
const id = ThreadId.make("dynamic-modes");
const choice = (option: string) => ({ mode: { option }, access: { option: "full-access" } });
const groups = discoveredModeGroups("cursor", {
  mode: [{ id: "agent", current: true }, { id: "ask" }, { id: "custom" }],
});
const run = <A, E>(effect: Effect.Effect<A, E>, available = true) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(ProviderRegistry, {
        getProviders: Effect.succeed(available ? [{ provider: "cursor", modeGroups: groups }] : []),
      } as unknown as typeof ProviderRegistry.Service),
    ),
  );

function setup(previous = "ask", pending: string | null = "custom", fail = false) {
  const session = {
    threadId: id,
    status: "ready",
    providerName: "cursor",
    runtimeMode: "approval-required",
    sessionEpoch: 7,
    activeTurnId: null,
  };
  let thread = {
    id,
    deletedAt: null,
    session,
    modelSelection: { provider: "cursor", model: "model" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    providerModeSelection: choice(previous),
    pendingSelection: pending ? choice(pending) : null,
    activities: [],
    proposedPlans: [],
    messages: [],
    latestTurn: null,
  } as unknown as OrchestrationThread;
  const commands: OrchestrationCommand[] = [];
  const applied: string[] = [];
  const stopped: number[] = [];
  let wait: Promise<void> = Promise.resolve();
  const started = Promise.withResolvers<void>();
  const services = {
    resolveThread: () => Effect.succeed(thread),
    setThreadSession: () => Effect.void,
    providerService: {
      listSessions: () => Effect.succeed([{ ...session, provider: "cursor" }]),
      setProviderModes: (_session: unknown, { runtimeMode }: { runtimeMode: string }) =>
        Effect.gen(function* () {
          applied.push(runtimeMode);
          started.resolve();
          yield* Effect.promise(() => wait);
          if (fail) return yield* Effect.fail(new Error("rejected"));
          return { ...session, runtimeMode };
        }),
      stopSession: ({ sessionEpoch }: { sessionEpoch: number }) =>
        Effect.sync(() => {
          stopped.push(sessionEpoch);
        }),
    },
    orchestrationEngine: {
      dispatch: (command: OrchestrationCommand) =>
        Effect.sync(() => {
          commands.push(command);
          return { sequence: commands.length };
        }),
    },
  } as unknown as SessionOpServices;
  return {
    applied,
    commands,
    stopped,
    started: started.promise,
    delay: (until: Promise<void>) => {
      wait = until;
    },
    change: (status: "stopped" | "ready") => {
      thread = {
        ...thread,
        session: { ...thread.session!, status, sessionEpoch: status === "stopped" ? 7 : 8 },
      };
    },
    apply: () => applyLiveProviderModes(services, thread, createdAt, () => Effect.succeed(id)),
    observe: () =>
      ingestAgentMode(services, thread, {
        type: "session.configured",
        provider: "cursor",
        sessionEpoch: 7,
        eventId: "dynamic",
        createdAt,
        payload: { config: { providerModeId: "custom" } },
      } as unknown as ProviderRuntimeEvent),
    decide: () =>
      decideThreadProviderModesCommand({
        command: {
          type: "thread.provider-modes.confirm",
          threadId: id,
          createdAt,
          commandId: CommandId.make("confirm"),
          expectedSessionEpoch: 7,
          expected: choice("custom"),
          selection: choice("custom"),
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        readModel: { threads: [thread] } as unknown as OrchestrationReadModel,
      }),
  };
}
describe("live ACP mode confirmation", () => {
  it("uses the custom mode's lower grant even with full prompt access", async () => {
    const f = setup();
    await run(f.apply());
    expect(f.applied).toEqual(["approval-required"]);
    expect(f.commands[0]).toMatchObject({
      selection: choice("custom"),
      runtimeMode: "approval-required",
      expectedSessionEpoch: 7,
    });
  });
  it("restores the previous custom mode without defaulting to full access", async () => {
    const f = setup("custom", "agent", true);
    await run(f.apply());
    expect(f.applied).toEqual(["full-access"]);
    expect(f.commands[0]).toMatchObject({
      selection: choice("custom"),
      runtimeMode: "approval-required",
      expectedSessionEpoch: null,
    });
  });
  it("follows a custom mode reported by the provider", async () => {
    const f = setup("agent", null);
    await run(f.observe());
    expect(f.commands[0]).toMatchObject({
      type: "thread.provider-modes.set",
      selection: choice("custom"),
      runtimeMode: "approval-required",
    });
  });
  it("does not grant access when the live mode list is missing", async () => {
    const f = setup("custom", "agent");
    await run(f.apply(), false);
    expect(f.applied).toHaveLength(0);
    expect(f.commands[0]).toMatchObject({
      selection: choice("custom"),
      runtimeMode: "approval-required",
    });
    await run(f.observe(), false);
    expect(f.stopped).toEqual([7]);
  });
  it.each(["stopped", "ready"] as const)(
    "fences a delayed setter when the session is now %s",
    async (status) => {
      const f = setup();
      const gate = Promise.withResolvers<void>();
      f.delay(gate.promise);
      const completion = run(f.apply());
      await f.started;
      await expect(run(f.decide())).resolves.toMatchObject({ type: "thread.provider-modes-set" });
      f.change(status);
      gate.resolve();
      await completion;
      expect(f.commands).toHaveLength(0);
      await expect(run(f.decide())).rejects.toThrow("active session has changed");
    },
  );
});
