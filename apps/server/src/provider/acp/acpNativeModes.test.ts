import { makeAcpSessionRuntimeMethods } from "./AcpSessionRuntime.methods.ts";
import { Effect, Ref } from "effect";
import { expect, it, vi } from "vitest";
import { applyAcpSessionMode } from "./acpNativeModes.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
it("refuses a stale explicit ACP choice instead of silently switching to the legacy agent", async () => {
  const setMode = vi.fn(() => Effect.void);
  const runtime = {
    getModeState: Effect.succeed({
      currentModeId: "agent",
      availableModes: [{ id: "agent", name: "Agent" }],
    }),
    setMode,
  } as unknown as AcpSessionRuntimeShape;
  const result = await Effect.runPromise(
    Effect.result(
      applyAcpSessionMode({
        runtime,
        runtimeMode: "full-access",
        interactionMode: "default",
        providerModeSelection: { mode: { option: "removed" } },
        mapError: (error) => error,
      }),
    ),
  );
  expect(result._tag).toBe("Failure");
  expect(setMode).not.toHaveBeenCalled();
});

const mode = (currentValue: string) => ({
  id: "mode",
  type: "select",
  name: "Mode",
  currentValue,
  options: [
    { value: "plan", name: "Plan" },
    { value: "agent", name: "Agent" },
  ],
});

it.each(["plan", "agent"])(
  "checks the ACP response before committing a switch when the provider reports %s",
  async (actual) => {
    const state = Ref.makeUnsafe({
      currentModeId: "agent",
      availableModes: [
        { id: "plan", name: "Plan" },
        { id: "agent", name: "Agent" },
      ],
    });
    const setSessionConfigOption = vi.fn(() => Effect.succeed({ configOptions: [mode(actual)] }));
    const runtime = makeAcpSessionRuntimeMethods({
      acp: { raw: { notify: vi.fn() }, agent: { setSessionConfigOption } },
      options: {},
      modeStateRef: state,
      startStateRef: Ref.makeUnsafe({ _tag: "Started", result: { sessionId: "s" } }),
      configOptionsRef: Ref.makeUnsafe([mode("plan")]),
    } as unknown as Parameters<typeof makeAcpSessionRuntimeMethods>[0]);
    const result = await Effect.runPromise(Effect.result(runtime.setMode("plan")));
    expect(setSessionConfigOption).toHaveBeenCalledOnce();
    expect(result._tag).toBe(actual === "plan" ? "Success" : "Failure");
    expect((await Effect.runPromise(runtime.getModeState))?.currentModeId).toBe(actual);
  },
);
