import { describe, expect, it } from "vitest";

import {
  buildNextProviderOptions,
  getProviderEffortField,
  getRawProviderEffort,
  patchProviderEffort,
  usesAcpReasoningOption,
} from "./model.effortFields";
import {
  normalizeOhMyPiModelOptionsWithCapabilities,
  normalizeAntigravityModelOptionsWithCapabilities,
} from "./model.normalize";

describe("CLIProxy effort options", () => {
  it("reads, updates, and clears the native effort field", () => {
    expect(getProviderEffortField("cliProxy")).toBe("effort");
    const options = patchProviderEffort("cliProxy", undefined, "xhigh");
    expect(options).toEqual({ effort: "xhigh" });
    expect(getRawProviderEffort("cliProxy", options)).toBe("xhigh");
    expect(patchProviderEffort("cliProxy", options, undefined)).toBeUndefined();
  });
});

describe("Antigravity effort options", () => {
  it("shares the ACP reasoning field with Cursor and Devin", () => {
    expect(usesAcpReasoningOption("antigravity")).toBe(true);
    expect(usesAcpReasoningOption("devin")).toBe(true);
    expect(usesAcpReasoningOption("cursor")).toBe(true);
    expect(usesAcpReasoningOption("muse")).toBe(false);
    expect(getProviderEffortField("antigravity")).toBe("reasoning");
  });

  it("reads legacy reasoningEffort and patches it into reasoning", () => {
    expect(getRawProviderEffort("antigravity", { reasoningEffort: " high " } as never)).toBe(
      "high",
    );
    expect(patchProviderEffort("antigravity", { reasoningEffort: "low" } as never, "high")).toEqual(
      {
        reasoning: "high",
      },
    );
    expect(buildNextProviderOptions("antigravity", undefined, { reasoningEffort: "low" })).toEqual({
      reasoning: "low",
    });
  });

  it("normalizes reasoning against the model's declared levels", () => {
    const caps = {
      reasoningEffortLevels: [
        { value: "low", label: "Low" },
        { value: "high", label: "High", isDefault: true },
      ],
      supportsFastMode: false,
      supportsThinkingToggle: false,
      contextWindowOptions: [],
      promptInjectedEffortLevels: [],
    } as never;
    expect(normalizeAntigravityModelOptionsWithCapabilities(caps, { reasoning: "low" })).toEqual({
      reasoning: "low",
    });
  });
});

it("preserves explicit off for oh-my-pi and clears it independently", () => {
  const options = patchProviderEffort("ohMyPi", undefined, "off");
  expect(options).toEqual({ thinkingLevel: "off" });
  expect(getRawProviderEffort("ohMyPi", options)).toBe("off");
  expect(patchProviderEffort("ohMyPi", options, undefined)).toBeUndefined();
});

it("keeps native max only on a supporting oh-my-pi model", () => {
  const caps = {
    reasoningEffortLevels: [{ value: "max", label: "Max" }],
    supportsFastMode: false,
    supportsThinkingToggle: false,
    contextWindowOptions: [],
    promptInjectedEffortLevels: [],
  };
  expect(normalizeOhMyPiModelOptionsWithCapabilities(caps, { thinkingLevel: "max" })).toEqual({
    thinkingLevel: "max",
  });
  expect(
    normalizeOhMyPiModelOptionsWithCapabilities(caps, { thinkingLevel: "high" }),
  ).toBeUndefined();
});
