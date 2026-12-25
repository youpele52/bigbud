import "../../index.css";
import { SettingsSearchProvider } from "../settings/SettingsSearch.context";

import type { VoiceModel, VoiceState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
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

  it("reveals a searched model and deselects only the recognizer", async () => {
    const state = voiceState();
    const view = await render(
      <SettingsSearchProvider query="Recognizer 19" terms={["Voice"]}>
        <VoiceModelCatalog
          state={{ ...state, preferences: { ...state.preferences, model: "recognizer-19" } }}
        />
      </SettingsSearchProvider>,
    );
    await expect.element(view.getByRole("heading", { name: "Recognizer 19" })).toBeVisible();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      await view.getByRole("button", { name: "Deselect Recognizer 19" }).click();
    } finally {
      confirm.mockRestore();
    }
    expect(command).toHaveBeenCalledExactlyOnceWith({
      type: "configure",
      preferences: { model: null },
    });
  });

  it("offers Delete only for installed models and deselects the one in use first", async () => {
    const state = voiceState("recognizer-19");
    const view = await render(
      <VoiceModelCatalog
        state={{ ...state, preferences: { ...state.preferences, model: "recognizer-19" } }}
      />,
    );
    await view.getByText("Browse all 20 speech models").click();
    const remove = view.getByRole("button", { name: /^Delete / });
    expect(remove.all()).toHaveLength(1);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    try {
      await remove.click();
      expect(command).not.toHaveBeenCalled();
      await remove.click();
      expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("in use now"));
      await expect
        .poll(() => command.mock.calls.map(([sent]) => sent))
        .toEqual([
          { type: "configure", preferences: { model: null } },
          { type: "remove", model: "recognizer-19" },
        ]);

      command.mockClear();
      command.mockRejectedValueOnce(new Error("Voice settings changed. Retry."));
      await remove.click();
      await expect.poll(() => command.mock.calls.length).toBe(1);
      expect(command).not.toHaveBeenCalledWith(expect.objectContaining({ type: "remove" }));
    } finally {
      confirm.mockRestore();
    }
  });

  it("shows the shared download bar, then an open-ended one while verifying", async () => {
    const state = voiceState();
    const download = { model: "recognizer-00", received: 500_000, total: 1_000_000 };
    const view = await render(
      <VoiceModelCatalog state={{ ...state, download: { ...download, stage: "downloading" } }} />,
    );
    await expect
      .element(view.getByRole("progressbar", { name: "Downloading Recognizer 00" }))
      .toHaveAttribute("aria-valuenow", "50");
    await expect.element(view.getByText("500 KB of 1.0 MB")).toBeVisible();
    await view.rerender(
      <VoiceModelCatalog state={{ ...state, download: { ...download, stage: "verifying" } }} />,
    );
    await expect
      .element(view.getByRole("progressbar", { name: "Verifying Recognizer 00" }))
      .not.toHaveAttribute("aria-valuenow");
  });

  it("sizes the download bar to half the text column, or all of it in a narrow card", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const state = voiceState();
    const download = { model: "recognizer-00", received: 500_000, total: 1_000_000 };
    const catalog = (width: number) => (
      <div style={{ width }}>
        <VoiceModelCatalog state={{ ...state, download: { ...download, stage: "downloading" } }} />
      </div>
    );
    try {
      await page.viewport(1280, 900);
      const view = await render(catalog(896));
      const progress = view.getByRole("progressbar", { name: "Downloading Recognizer 00" });
      await expect.element(progress).toBeVisible();
      const share = () => {
        const track = progress.element().querySelector('[data-slot="progress-track"]')!;
        const column = view.getByRole("heading", { name: "Recognizer 00" }).element()
          .parentElement!.parentElement!;
        return track.getBoundingClientRect().width / column.getBoundingClientRect().width;
      };
      expect(share()).toBeCloseTo(0.5, 2);
      await view.rerender(catalog(360));
      expect(share()).toBeCloseTo(1, 2);
    } finally {
      await page.viewport(viewport.width, viewport.height);
    }
  });

  it("shows an open-ended bar without a size while macOS installs Apple Speech", async () => {
    const state = voiceState("apple-speech");
    const view = await render(
      <VoiceModelCatalog
        state={{
          ...state,
          download: { model: "apple-speech", received: 0, total: 0, stage: "downloading" },
        }}
      />,
    );
    const progress = view.getByRole("progressbar", { name: "Downloading Apple Speech" });
    await expect.element(progress).not.toHaveAttribute("aria-valuenow");
    expect(progress.element().textContent).not.toMatch(/KB|MB/);
  });

  it("shows the download bar in the speech detection row", async () => {
    const state = voiceState();
    const view = await render(
      <VoiceModelCatalog
        state={{
          ...state,
          download: {
            model: "speech-detector",
            received: 250_000,
            total: 1_000_000,
            stage: "downloading",
          },
        }}
      />,
    );
    await expect
      .element(view.getByRole("progressbar", { name: "Downloading speech detection" }))
      .toHaveAttribute("aria-valuenow", "25");
    await expect.element(view.getByText("250 KB of 1.0 MB")).toBeVisible();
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
    await expect
      .element(view.getByRole("button", { name: "Select Recognizer 19", exact: true }))
      .toBeDisabled();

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
});
