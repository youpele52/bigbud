import "../../../index.css";

import type { PiModelOptions, ServerProviderModel } from "@bigbud/contracts";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { TraitsPicker } from "./TraitsPicker";

const PI_MODELS: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "reasoning-model",
    name: "Reasoning model",
    isCustom: false,
    capabilities: {
      reasoningEffortLevels: [
        { value: "off", label: "Off" },
        { value: "low", label: "Low" },
        { value: "high", label: "High" },
      ],
      supportsFastMode: false,
      supportsThinkingToggle: false,
      contextWindowOptions: [],
      promptInjectedEffortLevels: [],
    },
  },
];

describe("TraitsPicker (Pi)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("displays native Max once and allows returning to the OMP default", async () => {
    const onModelOptionsChange = vi.fn();
    const base = PI_MODELS[0]!;
    const screen = await render(
      <TraitsPicker
        provider="ohMyPi"
        models={[
          {
            ...base,
            capabilities: {
              ...base.capabilities!,
              reasoningEffortLevels: [{ value: "max", label: "Max", isDefault: true }],
            },
          },
        ]}
        model={base.slug}
        modelOptions={{ thinkingLevel: "max" }}
        prompt=""
        onPromptChange={() => undefined}
        onModelOptionsChange={onModelOptionsChange}
      />,
    );
    await page.getByRole("button", { name: "Max", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "oh-my-pi default" }).click();
    expect(onModelOptionsChange).toHaveBeenCalledWith(undefined);
    await screen.unmount();
  });

  it.each([
    ["pi", "Pi default"],
    ["ohMyPi", "oh-my-pi default"],
  ] as const)(
    "shows %s default on a fresh selection and persists the first explicit choice",
    async (provider, label) => {
      const onModelOptionsChange = vi.fn<(options: PiModelOptions | undefined) => void>();
      const screen = await render(
        <TraitsPicker
          provider={provider}
          models={PI_MODELS}
          model="reasoning-model"
          prompt=""
          onPromptChange={() => undefined}
          onModelOptionsChange={onModelOptionsChange as never}
        />,
      );

      await expect.element(page.getByRole("button", { name: label })).toBeVisible();
      await page.getByRole("button", { name: label }).click();
      await expect.element(page.getByRole("menuitemradio", { name: label })).toBeVisible();
      await expect.element(page.getByRole("menuitemradio", { name: "High" })).toBeVisible();
      expect(page.getByRole("menuitemradio", { name: "Minimal" }).query()).toBeNull();
      expect(page.getByRole("menuitemradio", { name: "Extra High" }).query()).toBeNull();

      await page.getByRole("menuitemradio", { name: "High" }).click();
      expect(onModelOptionsChange).toHaveBeenCalledWith({ thinkingLevel: "high" });

      await screen.unmount();
    },
  );
});
