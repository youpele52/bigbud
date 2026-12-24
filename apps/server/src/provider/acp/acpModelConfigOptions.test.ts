import type { ModelCapabilities } from "@bigbud/contracts";
import { assert, describe, it } from "@effect/vitest";
import type * as EffectAcpSchema from "effect-acp/schema";

import {
  buildAcpDiscoveredModels,
  buildAcpModelsFromConfigOptions,
  findAcpModelConfigOption,
} from "./acpModelConfigOptions.ts";

const empty: ModelCapabilities = {
  reasoningEffortLevels: [],
  supportsFastMode: false,
  supportsThinkingToggle: false,
  contextWindowOptions: [],
  promptInjectedEffortLevels: [],
};
const live: ModelCapabilities = { ...empty, supportsFastMode: true };

const modelOption = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "b",
  options: [
    { value: "a", name: "Model A" },
    { value: "b", name: "Model B" },
    { value: "a", name: "Duplicate A" },
  ],
} as unknown as EffectAcpSchema.SessionConfigOption;

describe("acpModelConfigOptions", () => {
  it("finds the model config option by category", () => {
    assert.equal(findAcpModelConfigOption([modelOption])?.id, "model");
    assert.equal(findAcpModelConfigOption([]), undefined);
  });

  it("builds deduplicated models, giving the current one live capabilities", () => {
    const models = buildAcpModelsFromConfigOptions([modelOption], {
      current: () => live,
      other: empty,
    });
    assert.deepEqual(
      models.map((model) => [model.slug, model.name, model.capabilities?.supportsFastMode]),
      [
        ["a", "Model A", false],
        ["b", "Model B", true],
      ],
    );
  });

  it("returns no models without a model option", () => {
    assert.deepEqual(
      buildAcpModelsFromConfigOptions(undefined, { current: () => live, other: empty }),
      [],
    );
  });

  it("skips empty slugs", () => {
    const models = buildAcpDiscoveredModels([
      { slug: "", name: "None", capabilities: empty },
      { slug: "x", name: "X", capabilities: empty },
    ]);
    assert.deepEqual(
      models.map((model) => model.slug),
      ["x"],
    );
  });
});
