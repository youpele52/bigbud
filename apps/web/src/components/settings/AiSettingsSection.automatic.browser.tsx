import type { ModelSelection } from "@bigbud/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/settings";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  selection: null as ModelSelection | null,
  updateSettings: vi.fn(),
  recentModel: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useLocation: () => ({ pathname: "/settings/ai", hash: "" }),
}));
vi.mock("../../hooks/useSettings", () => ({
  useSettings: () => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    textGenerationModelSelection: mocks.selection,
  }),
  useUpdateSettings: () => ({ updateSettings: mocks.updateSettings }),
}));
vi.mock("../../rpc/serverState", () => ({ useServerProviders: () => [] }));
vi.mock("../../rpc/nativeApi", () => ({
  ensureNativeApi: () => ({ server: { getRecentSuccessfulModel: mocks.recentModel } }),
}));
vi.mock("../../models/provider", () => ({
  resolveAppModelSelectionState: (settings: { textGenerationModelSelection: unknown }) =>
    settings.textGenerationModelSelection ?? { provider: "codex", model: "default-model" },
  getCustomModelOptionsByProvider: () => ({
    claudeAgent: [{ slug: "claude-opus-5", name: "Claude Opus 5" }],
  }),
}));
vi.mock("../chat/provider/ProviderModelPicker", () => ({
  ProviderModelPicker: (props: {
    triggerLabel?: string;
    onProviderModelChange: (provider: string, model: string) => void;
  }) => (
    <button type="button" onClick={() => props.onProviderModelChange("codex", "gpt-5.4")}>
      {props.triggerLabel ?? "Set model"}
    </button>
  ),
}));
vi.mock("../chat/provider/TraitsPicker", () => ({
  TraitsPicker: (props: { onModelOptionsChange: (options: unknown) => void }) => (
    <button type="button" onClick={() => props.onModelOptionsChange({ reasoningEffort: "high" })}>
      Traits
    </button>
  ),
}));
vi.mock("./AiSettingsSection.promptSuggestions", () => ({
  PromptSuggestionSettingsRows: () => null,
}));

import { AiSettingsSection } from "./AiSettingsSection";

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AiSettingsSection />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  mocks.selection = null;
  mocks.updateSettings.mockReset();
  mocks.recentModel.mockReset();
  document.body.innerHTML = "";
});

it("names the recent model Automatic resolves to and never offers traits that would save one", async () => {
  mocks.recentModel.mockResolvedValue({ provider: "claudeAgent", model: "claude-opus-5" });
  const screen = await renderSection();
  await expect
    .element(screen.getByRole("button", { name: "Automatic · Claude Opus 5" }))
    .toBeVisible();
  await expect
    .element(screen.getByText("Reasoning options apply once a model is chosen."))
    .toBeVisible();
  expect(screen.getByRole("button", { name: "Traits" }).query()).toBeNull();
  expect(mocks.updateSettings).not.toHaveBeenCalled();
});

it("says none yet when no chat has succeeded", async () => {
  mocks.recentModel.mockResolvedValue(null);
  const screen = await renderSection();
  await expect.element(screen.getByRole("button", { name: "Automatic · none yet" })).toBeVisible();
});

it("falls back to a plain Automatic label when the server cannot report a model", async () => {
  mocks.recentModel.mockRejectedValue(new Error("unknown method"));
  const screen = await renderSection();
  await expect.element(screen.getByRole("button", { name: "Automatic" })).toBeVisible();
});

it("still saves an explicit model choice from Automatic", async () => {
  mocks.recentModel.mockResolvedValue(null);
  const screen = await renderSection();
  await screen.getByRole("button", { name: "Automatic · none yet" }).click();
  expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
    textGenerationModelSelection: { provider: "codex", model: "gpt-5.4" },
  });
});

it("edits traits for a set model and can return to Automatic", async () => {
  mocks.selection = { provider: "codex", model: "gpt-5.4" };
  const screen = await renderSection();
  await expect.element(screen.getByRole("button", { name: "Set model" })).toBeVisible();
  expect(mocks.recentModel).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Traits" }).click();
  expect(mocks.updateSettings).toHaveBeenLastCalledWith({
    textGenerationModelSelection: {
      provider: "codex",
      model: "gpt-5.4",
      options: { reasoningEffort: "high" },
    },
  });
  await screen.getByRole("button", { name: "Reset text generation model to default" }).click();
  expect(mocks.updateSettings).toHaveBeenLastCalledWith({
    textGenerationModelSelection: DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
  });
});
