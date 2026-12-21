import { describe, expect, it } from "vitest";

import { upsertModelSelectionWithOptions } from "./actions.model.store.options";
import { normalizeModelSelection, normalizeProviderModelOptions } from "./normalization.store";

describe("Antigravity model selection", () => {
  it("keeps the model and patches reasoning on the current selection", () => {
    expect(
      upsertModelSelectionWithOptions(
        "antigravity",
        { provider: "antigravity", model: "gemini-future-pro", options: { reasoning: "low" } },
        { reasoning: "high" },
      ),
    ).toEqual({
      provider: "antigravity",
      model: "gemini-future-pro",
      options: { reasoning: "high" },
    });
  });

  it("starts from the provider default model when another provider is current", () => {
    expect(
      upsertModelSelectionWithOptions(
        "antigravity",
        { provider: "devin", model: "default" },
        { reasoning: "medium" },
      ),
    ).toEqual({ provider: "antigravity", model: "default", options: { reasoning: "medium" } });
  });

  it("round-trips unknown persisted model and reasoning values", () => {
    const persisted = {
      provider: "antigravity",
      model: "unlisted-model",
      options: { reasoning: " unlisted-level " },
    };
    expect(normalizeModelSelection(persisted)).toEqual({
      provider: "antigravity",
      model: "unlisted-model",
      options: { reasoning: "unlisted-level" },
    });
    expect(
      normalizeProviderModelOptions({ antigravity: { reasoningEffort: "max" } }, "antigravity"),
    ).toMatchObject({ antigravity: { reasoning: "max" } });
    expect(
      normalizeProviderModelOptions({ antigravity: { reasoning: "   " } }, "antigravity"),
    ).toBeNull();
  });
});
