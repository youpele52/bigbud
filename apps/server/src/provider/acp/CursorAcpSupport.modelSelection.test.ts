import { Effect } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vitest";

import type { CursorHost } from "../Layers/Cursor/Provider.host.ts";
import { applyCursorAcpModelSelection, grokUnavailableModel } from "./CursorAcpSupport.ts";

const grokModelOption = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "grok-4.7-medium",
  options: [{ value: "grok-4.7-medium", name: "Grok 4.7" }],
} as unknown as EffectAcpSchema.SessionConfigOption;

function run(host: CursorHost | undefined, model: string, options = [grokModelOption]) {
  const setModelCalls: Array<string> = [];
  const runtime = {
    getConfigOptions: Effect.succeed(options),
    setConfigOption: () => Effect.void,
    setModel: (value: string) => Effect.sync(() => void setModelCalls.push(value)),
  };
  return Effect.runPromise(
    applyCursorAcpModelSelection({
      runtime,
      model,
      modelOptions: undefined,
      mapError: ({ step }) => step,
      ...(host ? { host } : {}),
    }),
  ).then(() => setModelCalls);
}

describe("applyCursorAcpModelSelection model availability", () => {
  it("keeps Grok's current model when the requested one is not advertised", async () => {
    expect(await run("grok-unified", "claude-sonnet-4-5")).toEqual([]);
  });

  it("sets an advertised Grok model", async () => {
    expect(await run("grok-unified", "grok-4.7-medium")).toEqual(["grok-4.7-medium"]);
  });

  it("still sets the model on Grok when no model list is advertised", async () => {
    expect(await run("grok-unified", "claude-sonnet-4-5", [])).toEqual(["claude-sonnet-4-5"]);
  });

  it("leaves the legacy CLI unchanged", async () => {
    expect(await run("legacy-cursor", "claude-sonnet-4-5")).toEqual(["claude-sonnet-4-5"]);
    expect(await run(undefined, "claude-sonnet-4-5")).toEqual(["claude-sonnet-4-5"]);
  });
});

describe("grokUnavailableModel", () => {
  it("accepts the raw id or its base id", () => {
    expect(grokUnavailableModel([grokModelOption], "grok-4.7-medium[x=1]", "grok-4.7-medium")).toBe(
      undefined,
    );
  });

  it("lists the advertised ids when the request is missing", () => {
    expect(grokUnavailableModel([grokModelOption], "default", "default")).toEqual([
      "grok-4.7-medium",
    ]);
  });
});
