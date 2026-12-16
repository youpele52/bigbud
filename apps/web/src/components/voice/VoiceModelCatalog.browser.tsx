import "../../index.css";

import type { VoiceModel, VoiceState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { VoiceModelCatalog } from "./VoiceModelCatalog";

const command = vi.fn(async (_command: unknown) => undefined);

function voiceState(recommended: string | null = "recognizer-00"): VoiceState {
  const recognizers: VoiceModel[] = Array.from({ length: 20 }, (_, index) => {
    const suffix = String(index).padStart(2, "0");
    return {
      id: `recognizer-${suffix}`,
      name: `Recognizer ${suffix}`,
      bytes: 1_000_000,
      languages: ["English"],
      live: false,
      ...(index === 19 ? { compatible: false } : {}),
      installed: index === 19,
      external: false,
      license: "Test",
      repository: "https://example.test/recognizer",
    };
  });

  return {
    preferences: {
      enabled: false,
      global: false,
      paused: false,
      shortcut: "Alt+V",
      language: "en",
      model: null,
      device: null,
      previewMain: true,
      previewFloaty: true,
      previewExternal: false,
      waveform: true,
      cleanup: "off",
    },
    models: [
      ...recognizers,
      {
        id: "apple-speech",
        name: "Apple Speech",
        bytes: 0,
        languages: ["English"],
        live: false,
        installed: false,
        external: false,
        license: "macOS",
        repository: "",
      },
      {
        id: "speech-detector",
        name: "Silero speech detector",
        bytes: 1_000_000,
        languages: [],
        live: false,
        installed: true,
        external: false,
        license: "Test",
        repository: "https://example.test/silero",
      },
    ],
    recommended,
    devices: [],
    microphone: "granted",
    shortcutActive: false,
    download: null,
    status: "idle",
    sessionId: null,
    scanning: false,
    error: null,
    externalDelivery: "automatic",
  };
}

async function expectAllModelsOnce(
  view: Awaited<ReturnType<typeof render>>,
  browseAlreadyOpen = false,
) {
  if (!browseAlreadyOpen) await view.getByText("Browse all 20 speech models").click();
  for (let index = 0; index < 20; index += 1) {
    const suffix = String(index).padStart(2, "0");
    expect(view.getByRole("heading", { name: `Recognizer ${suffix}` }).all()).toHaveLength(1);
  }
  expect(view.getByRole("heading", { name: "Apple Speech" }).all()).toHaveLength(1);
}

describe("VoiceModelCatalog", () => {
  beforeEach(() => {
    command.mockClear();
    window.desktopBridge = { voice: { command } } as never;
  });

  afterEach(() => {
    delete window.desktopBridge;
  });

  it("counts downloadable recognizers separately and keeps download distinct from selection", async () => {
    const view = await render(<VoiceModelCatalog state={voiceState()} />);

    expect(
      view.getByText(/20 speech model downloads plus Apple Speech managed by macOS/),
    ).toBeVisible();
    expect(view.getByText("Browse all 20 speech models")).toBeVisible();
    expect(view.getByRole("heading", { name: "Apple Speech" })).toBeVisible();
    expect(command).not.toHaveBeenCalled();

    await view.getByText("Browse all 20 speech models").click();
    await expectAllModelsOnce(view, true);
    await expect.element(view.getByRole("heading", { name: "Recognizer 01" })).toBeVisible();
    await expect.element(view.getByRole("button", { name: "Use this model" })).toBeDisabled();

    await view.getByRole("button", { name: "Download" }).nth(1).click();
    expect(command).toHaveBeenCalledOnce();
    expect(command).toHaveBeenCalledWith({ type: "install", model: "recognizer-01" });
    expect(command).not.toHaveBeenCalledWith(expect.objectContaining({ type: "configure" }));
  });

  it("shows each recognizer once with Apple recommended", async () => {
    const view = await render(<VoiceModelCatalog state={voiceState("apple-speech")} />);

    expect(view.getByRole("heading", { name: "Apple Speech" }).all()).toHaveLength(1);
    expect(command).not.toHaveBeenCalled();
    await expectAllModelsOnce(view);
  });

  it("shows each recognizer once without an active recommendation", async () => {
    const view = await render(<VoiceModelCatalog state={voiceState(null)} />);

    expect(command).not.toHaveBeenCalled();
    await expectAllModelsOnce(view, true);
  });

  it("hides runtime actions when no released runtime is advertised", async () => {
    const view = await render(<VoiceModelCatalog state={voiceState()} />);

    expect(view.getByText("Browse all 20 speech models")).toBeVisible();
    expect(view.getByText("Voice processing runtime").elements()).toHaveLength(0);
    expect(view.getByRole("button", { name: /voice runtime/i }).elements()).toHaveLength(0);
    expect(command).not.toHaveBeenCalled();
  });

  it("distinguishes curated regional matches from measured recommendations", async () => {
    const state = voiceState();
    state.models[0]!.regional = true;
    const regional = await render(<VoiceModelCatalog state={state} />);
    expect(regional.getByText("Curated regional match for your language")).toBeVisible();

    state.models[0]!.regional = false;
    state.measuredRecommendation = "recognizer-00";
    const measured = await render(<VoiceModelCatalog state={state} />);
    expect(measured.getByText("Measured recommendation for your device")).toBeVisible();
  });

  it("requires a separately installed runtime for runtime-dependent packages", async () => {
    const state = voiceState();
    state.runtime = { version: "1.2.3", bytes: 4_000_000, installed: false };
    state.models[0]!.runtimeRequired = true;
    state.models[0]!.installed = true;
    state.models[1]!.runtimeRequired = true;
    state.models[0]!.regional = true;
    state.models[0]!.previewMode = "windowed";
    state.models[0]!.repository = "https://huggingface.co/example/model";
    state.storage = {
      freeBytes: 10_000_000,
      managedBytes: 0,
      folders: [],
      forgotten: [],
      partials: { "speech-detector": 0, "recognizer-00": 100_000, "voice-runtime": 1_000_000 },
    };
    const view = await render(<VoiceModelCatalog state={state} />);

    expect(view.getByText("Curated regional match")).toBeVisible();
    expect(view.getByText(/Windowed previews/)).toBeVisible();
    expect(
      view.getByRole("link", { name: /View model on Hugging Face/ }).element(),
    ).toHaveAttribute("href", "https://huggingface.co/example/model");
    expect(
      view
        .getByRole("region", { name: "Compatible speech model" })
        .getByText(/License and usage restrictions: Test/),
    ).toBeVisible();
    expect(view.getByRole("button", { name: "Use this model" })).toBeDisabled();
    await view.getByText("Browse all 20 speech models").click();
    expect(view.getByRole("button", { name: "Install voice runtime first" })).toBeDisabled();
    const repairButton = view.getByRole("button", { name: "Repair voice runtime" });
    expect(repairButton).toBeVisible();
    expect(view.getByText(/Voice runtime is not installed \(3\.0 MB separately\)/)).toBeVisible();
    await repairButton.click();
    expect(command).toHaveBeenCalledWith({ type: "install-runtime" });

    expect(view.getByRole("button", { name: "Install voice runtime first" })).toBeDisabled();
    expect(command).not.toHaveBeenCalledWith({ type: "install", model: "recognizer-00" });
  });

  it("shows runtime progress and cancellation, and allows idle removal only when unselected", async () => {
    const state = voiceState();
    state.runtime = { version: "1.2.3", bytes: 4_000_000, installed: false };
    state.download = {
      model: "voice-runtime",
      component: "runtime",
      received: 2_000_000,
      total: 4_000_000,
      stage: "downloading",
    };
    const view = await render(<VoiceModelCatalog state={state} />);

    expect(view.getByText("Downloading voice runtime…")).toBeVisible();
    await view.getByRole("button", { name: "Cancel runtime download" }).click();
    expect(command).toHaveBeenCalledWith({ type: "cancelDownload" });

    state.download = null;
    state.runtime.installed = true;
    state.models[0]!.runtimeRequired = true;
    state.preferences.model = state.models[0]!.id;
    const selected = await render(<VoiceModelCatalog state={state} />);
    expect(selected.getByRole("button", { name: "Remove voice runtime" }).elements()).toHaveLength(
      0,
    );

    state.preferences.model = null;
    const idle = await render(<VoiceModelCatalog state={state} />);
    expect(idle.getByRole("button", { name: "Remove voice runtime" })).toBeVisible();
  });
});
