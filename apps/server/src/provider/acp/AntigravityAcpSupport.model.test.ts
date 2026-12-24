import { Effect } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it, vi } from "vitest";

import {
  applyAntigravityModelSelection,
  antigravityListedModels,
  type AntigravityModelSelectionErrorContext,
} from "./AntigravityAcpSupport.model.ts";
import { ExactDelegatedAcpEffort } from "./acpSessionEffort.ts";

const select = (id: string, category: string, currentValue: string, values: Array<string>) =>
  ({
    id,
    name: id,
    category,
    type: "select",
    currentValue,
    options: values.map((value) => ({ value, name: value.toUpperCase() })),
  }) as EffectAcpSchema.SessionConfigOption;

const LEVELS: Record<string, Array<string>> = {
  "gemini-helium": ["low", "medium", "high", "xhigh"],
  "gemini-4-hydrogen": ["low", "high"],
};

/** A runtime whose thought_level follows the selected model, like agy (G5). */
function fakeRuntime(initialModel = "gemini-helium") {
  let model = initialModel;
  let level = "high";
  const options = () => [
    select("model", "model", model, Object.keys(LEVELS)),
    select("thought_level", "thought_level", level, LEVELS[model]!),
  ];
  const runtime = {
    getConfigOptions: Effect.sync(options),
    setModel: vi.fn((next: string) =>
      Effect.sync(() => {
        model = next;
        level = "high";
      }),
    ),
    setConfigOption: vi.fn((id: string, value: string) =>
      Effect.sync(() => {
        if (id === "thought_level") level = value;
        if (id === "model") model = value;
      }),
    ),
  };
  return runtime;
}

const mapError = (context: AntigravityModelSelectionErrorContext) => context;

describe("applyAntigravityModelSelection", () => {
  it("sends nothing for the default sentinel and reports the real model", async () => {
    const runtime = fakeRuntime();
    const result = await Effect.runPromise(
      applyAntigravityModelSelection({ runtime, model: "default", mapError }),
    );
    expect(result).toEqual({ model: "gemini-helium", thinkingLevel: "high" });
    expect(runtime.setModel).not.toHaveBeenCalled();
    expect(runtime.setConfigOption).not.toHaveBeenCalled();
  });

  it("fails an unlisted model before anything is sent", async () => {
    const runtime = fakeRuntime();
    const error = await Effect.runPromise(
      Effect.flip(applyAntigravityModelSelection({ runtime, model: "gemini-old", mapError })),
    );
    expect(error.step).toBe("unlisted-model");
    expect(error.cause.message).toContain("not submitted");
    expect(runtime.setModel).not.toHaveBeenCalled();
  });

  it("selects the model, then a level the new model offers", async () => {
    const runtime = fakeRuntime();
    const result = await Effect.runPromise(
      applyAntigravityModelSelection({
        runtime,
        model: "gemini-4-hydrogen",
        modelOptions: { reasoning: "low" },
        mapError,
      }),
    );
    expect(runtime.setModel).toHaveBeenCalledWith("gemini-4-hydrogen");
    expect(runtime.setConfigOption).toHaveBeenCalledWith("thought_level", "low");
    expect(result).toEqual({ model: "gemini-4-hydrogen", thinkingLevel: "low" });
  });

  it("skips a level the model does not offer", async () => {
    const runtime = fakeRuntime();
    const result = await Effect.runPromise(
      applyAntigravityModelSelection({
        runtime,
        model: "gemini-4-hydrogen",
        modelOptions: { reasoning: "medium" },
        mapError,
      }),
    );
    expect(runtime.setConfigOption).not.toHaveBeenCalled();
    expect(result.thinkingLevel).toBe("high");
  });

  it("re-applies the saved model after a resume reset it (#1460)", async () => {
    const runtime = fakeRuntime("gemini-helium");
    await Effect.runPromise(
      applyAntigravityModelSelection({
        runtime,
        model: "gemini-4-hydrogen",
        modelOptions: { reasoning: "high" },
        mapError,
      }),
    );
    expect(runtime.setModel).toHaveBeenCalledWith("gemini-4-hydrogen");
  });

  it("applies the exact delegated effort", async () => {
    const runtime = fakeRuntime();
    const result = await Effect.runPromise(
      applyAntigravityModelSelection({ runtime, model: "gemini-helium", mapError }).pipe(
        Effect.provideService(ExactDelegatedAcpEffort, "xhigh"),
      ),
    );
    expect(result.thinkingLevel).toBe("xhigh");
    const missing = await Effect.runPromise(
      Effect.flip(
        applyAntigravityModelSelection({ runtime, model: "gemini-4-hydrogen", mapError }).pipe(
          Effect.provideService(ExactDelegatedAcpEffort, "medium"),
        ),
      ),
    );
    expect(missing.step).toBe("set-thought-level");
  });

  it("flattens option groups without merging distinct ids", () => {
    const grouped = {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "a",
      options: [
        { group: "g1", name: "G1", options: [{ value: "a", name: "Same" }] },
        { group: "g2", name: "G2", options: [{ value: "b", name: "Same" }] },
      ],
    } as unknown as EffectAcpSchema.SessionConfigOption;
    expect(antigravityListedModels([grouped]).map((entry) => entry.value)).toEqual(["a", "b"]);
  });
});
