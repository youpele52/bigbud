import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vitest";

import {
  buildAntigravityCatalog,
  buildAntigravityServerModels,
  mergeAntigravityLiveConfigOptions,
} from "./Provider.models.ts";

const select = (id: string, current: string, values: Array<[string, string]>) =>
  ({
    id,
    name: id,
    category: id,
    type: "select",
    currentValue: current,
    options: values.map(([value, name]) => ({ value, name })),
  }) as EffectAcpSchema.SessionConfigOption;

const MODELS: Array<[string, string]> = [
  ["gemini-helium", "Gemini Helium"],
  ["gemini-4-hydrogen", "Gemini Hydrogen"],
];
const options = (model: string, level: string, levels: Array<string>) => [
  select("model", model, MODELS),
  select(
    "thought_level",
    level,
    levels.map((value) => [value, value.toUpperCase()]),
  ),
];

const levelsOf = (models: ReturnType<typeof buildAntigravityServerModels>, slug: string) =>
  models
    .find((model) => model.slug === slug)
    ?.capabilities?.reasoningEffortLevels.map(
      (level) => `${level.value}${level.isDefault ? "*" : ""}`,
    );

describe("Antigravity model catalog", () => {
  const catalog = buildAntigravityCatalog(
    options("gemini-helium", "high", ["low", "medium", "high", "xhigh"]),
    new Map([["gemini-4-hydrogen", options("gemini-4-hydrogen", "low", ["low", "high"])]]),
  );

  it("gives each model only the levels it reported, with its default marked", () => {
    const models = buildAntigravityServerModels(catalog);
    expect(models.map((model) => model.slug)).toEqual(["gemini-helium", "gemini-4-hydrogen"]);
    expect(levelsOf(models, "gemini-helium")).toEqual(["low", "medium", "high*", "xhigh"]);
    expect(levelsOf(models, "gemini-4-hydrogen")).toEqual(["low*", "high"]);
    expect(catalog.defaultModel).toBe("gemini-helium");
  });

  it("never lets a live session overwrite a model's default level", () => {
    const live = mergeAntigravityLiveConfigOptions(
      catalog,
      options("gemini-helium", "xhigh", ["low", "medium", "high", "xhigh"]),
    );
    expect(levelsOf(buildAntigravityServerModels(live), "gemini-helium")).toEqual([
      "low",
      "medium",
      "high*",
      "xhigh",
    ]);
    const dropped = mergeAntigravityLiveConfigOptions(
      catalog,
      options("gemini-helium", "low", ["low", "medium"]),
    );
    expect(levelsOf(buildAntigravityServerModels(dropped), "gemini-helium")).toEqual([
      "low",
      "medium",
    ]);
  });

  it("labels duplicate names and keeps distinct ids", () => {
    const models = buildAntigravityServerModels(
      buildAntigravityCatalog([
        select("model", "a", [
          ["a", "Same"],
          ["b", "Same"],
          ["a", "Again"],
        ]),
      ]),
    );
    expect(models.map((model) => [model.slug, model.name])).toEqual([
      ["a", "Same"],
      ["b", "Same (b)"],
    ]);
  });
});
