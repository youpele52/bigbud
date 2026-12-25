import "../../index.css";

import type { VoiceState } from "@bigbud/contracts/voice";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import { SettingsSearchProvider } from "./SettingsSearch.context";
import { VoiceReadbackSettings } from "./VoiceReadbackSettings";

const command = vi.fn(async (_command: unknown) => undefined);

function state(overrides: Partial<VoiceState> = {}): VoiceState {
  return {
    preferences: {
      enabled: true,
      dictationEnabled: true,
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
    readback: {
      enabled: true,
      acknowledged: true,
      mode: "full",
      voice: null,
      rate: 1,
      includeCode: false,
      includePaths: true,
      includeUrls: true,
      voices: [{ id: "local:en-US-samantha", name: "Samantha", language: "en-US" }],
      status: "idle",
    },
    models: [],
    recommended: null,
    devices: [],
    microphone: "unavailable",
    shortcutActive: false,
    download: null,
    status: "idle",
    sessionId: null,
    scanning: false,
    error: null,
    externalDelivery: "automatic",
    ...overrides,
  };
}

describe("VoiceReadbackSettings", () => {
  beforeEach(() => {
    command.mockClear();
    window.desktopBridge = { voice: { command } } as never;
  });

  afterEach(() => {
    delete window.desktopBridge;
  });

  it("shows a resolved default voice without changing the saved selection", async () => {
    const readback = { ...state().readback!, defaultVoiceId: "local:en-US-samantha" };
    const view = await render(<VoiceReadbackSettings state={state({ readback })} />);
    await expect
      .element(view.getByRole("combobox", { name: "Readback voice" }))
      .toHaveTextContent("System default · Samantha (en-US)");
    expect(command).not.toHaveBeenCalled();
  });

  it("keeps 103 voices scrollable and opens on the saved speaker within half the window", async () => {
    const voices = Array.from({ length: 103 }, (_, index) => ({
      id: `local:voice-${index}`,
      name: `Speaker ${index}`,
      language: "en-US",
    }));
    const readback = { ...state().readback!, voices, voice: "local:voice-78" };
    const view = await render(
      <SettingsSearchProvider query="" terms={[]}>
        <VoiceReadbackSettings state={state({ readback })} />
      </SettingsSearchProvider>,
    );
    await view.getByRole("combobox", { name: "Readback voice" }).click();
    await vi.waitFor(() => {
      const popup = document.querySelector<HTMLElement>('[data-slot="select-popup"]')!;
      const list = popup.querySelector<HTMLElement>('[data-slot="select-list"]')!;
      const selected = list.querySelector('[aria-selected="true"]')!;
      expect(selected.textContent).toContain("Speaker 78");
      expect(popup.offsetHeight).toBeGreaterThan(window.innerHeight / 3);
      expect(popup.offsetHeight).toBeLessThanOrEqual(Math.ceil(window.innerHeight / 2));
      expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
      const bounds = list.getBoundingClientRect();
      expect(selected.getBoundingClientRect().top).toBeGreaterThanOrEqual(bounds.top);
      expect(selected.getBoundingClientRect().bottom).toBeLessThanOrEqual(bounds.bottom);
    });
    await userEvent.keyboard("{End}{Enter}");
    await expect
      .poll(() => command.mock.calls.at(-1)?.[0])
      .toEqual({
        type: "readback-configure",
        preferences: { voice: "local:voice-102" },
      });
  });

  it("selects a downloaded speaker by keyboard in a narrow settings panel", async () => {
    const prefs = state().readback!;
    const readback = {
      ...prefs,
      voices: [
        ...prefs.voices,
        { id: "neural:kokoro:0", name: "Kokoro INT8 · 1", language: "en-US" },
      ],
      packs: [
        {
          id: "kokoro" as const,
          name: "Kokoro INT8",
          installed: true,
          external: true,
          license: "Apache-2.0 model",
          speakers: 54,
          bytes: 148361525,
          recommended: true,
        },
      ],
    };
    const view = await render(
      <div style={{ width: 340 }}>
        <VoiceReadbackSettings state={state({ readback })} />
      </div>,
    );
    expect(view.getByText(/Local folder/)).toBeVisible();
    expect(view.getByRole("button", { name: "Delete Kokoro INT8" }).query()).toBeNull();
    const select = view.getByRole("combobox", { name: "Readback voice" });
    const bounds = select.element().getBoundingClientRect();
    const panel = view.container.firstElementChild!.getBoundingClientRect();
    expect(bounds.right).toBeLessThanOrEqual(panel.right);
    await select.click();
    await userEvent.keyboard("{End}{Enter}");
    await expect.poll(() => command.mock.calls.length).toBe(1);
    expect(command).toHaveBeenCalledWith({
      type: "readback-configure",
      preferences: { voice: "neural:kokoro:0" },
    });
  });

  it("shows the sample sentence and lets the keyboard adjust the playback multiplier", async () => {
    const view = await render(<VoiceReadbackSettings state={state()} />);
    expect(view.getByText(/This is how bigbud will read your chat replies/)).toBeVisible();
    expect(view.getByText("1×")).toBeVisible();
    const slider = view.getByRole("slider", { name: "Speaking rate" });
    (slider.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{Home}");
    await vi.waitFor(() =>
      expect(command).toHaveBeenCalledWith({
        type: "readback-configure",
        preferences: { rate: 0.5 },
      }),
    );
    await view.rerender(
      <VoiceReadbackSettings state={state({ readback: { ...state().readback!, rate: 0.5 } })} />,
    );
    await expect.element(slider).toHaveAttribute("aria-valuetext", "0.5×");
    expect(view.getByText("0.5×")).toBeVisible();
  });
  it("disables the rate only while a fixed-speed voice is selected, keeping the saved rate", async () => {
    const pack = {
      id: "pocket" as const,
      name: "Pocket TTS",
      installed: true,
      license: "CC BY 4.0 model",
      speakers: 2,
      bytes: 1,
      recommended: false,
      fixedRate: true,
    };
    const readback = {
      ...state().readback!,
      rate: 1.4,
      voice: "neural:pocket:0",
      voices: [
        ...state().readback!.voices,
        { id: "neural:pocket:0", name: "Pocket TTS · Alba", language: "en-US" },
      ],
      packs: [pack],
    };
    const view = await render(<VoiceReadbackSettings state={state({ readback })} />);
    const slider = view.getByRole("slider", { name: "Speaking rate" });
    await expect.element(slider).toBeDisabled();
    expect(view.getByText(/reads at its own speed/)).toBeVisible();
    await view.rerender(
      <VoiceReadbackSettings state={state({ readback: { ...readback, voice: null } })} />,
    );
    await expect.element(slider).toBeEnabled();
    await expect.element(slider).toHaveAttribute("aria-valuetext", "1.4×");
    expect(command).not.toHaveBeenCalled();
  });
  it("preserves quick keyboard steps across delayed saves and accepts a pointer adjustment", async () => {
    let releaseFirst!: () => void;
    let releaseLast!: () => void;
    command.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          releaseFirst = () => resolve(undefined);
        }),
    );
    command.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          releaseLast = () => resolve(undefined);
        }),
    );
    const view = await render(<VoiceReadbackSettings state={state()} />);
    const slider = view.getByRole("slider", { name: "Speaking rate" });
    (slider.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(command.mock.calls.map(([cmd]) => cmd)).toEqual(
      [1.1, 1.2].map((rate) => ({ type: "readback-configure", preferences: { rate } })),
    );
    releaseFirst();
    await view.rerender(
      <VoiceReadbackSettings state={state({ readback: { ...state().readback!, rate: 1.1 } })} />,
    );
    await expect.element(slider).toHaveAttribute("aria-valuetext", "1.2×");
    releaseLast();
    await view.rerender(
      <VoiceReadbackSettings state={state({ readback: { ...state().readback!, rate: 1.2 } })} />,
    );
    const track = view.container.querySelector<HTMLElement>("[data-speaking-rate-track]")!;
    await userEvent.click(track, {
      position: { x: track.clientWidth - 1, y: track.clientHeight / 2 },
    });
    expect(command).toHaveBeenLastCalledWith({
      type: "readback-configure",
      preferences: { rate: 2 },
    });
  });
  it("respects a saved Full selection and uses only discovered native voices", async () => {
    const view = await render(<VoiceReadbackSettings state={state()} />);

    expect(view.getByRole("combobox", { name: "Reading mode" })).toMatchTextContent("full");
    expect(view.getByRole("combobox", { name: "Readback voice" })).toBeVisible();
    expect(view.getByRole("switch", { name: "Use chat model as fallback" }).query()).toBeNull();
    expect(view.getByRole("switch", { name: "Include inline code" })).toBeChecked();
    expect(view.getByRole("switch", { name: "Include code blocks" })).not.toBeChecked();
    expect(view.getByRole("switch", { name: "Include paths" })).toBeChecked();
    expect(view.getByRole("switch", { name: "Include URLs" })).toBeChecked();
    expect(command).not.toHaveBeenCalled();

    await view.getByRole("button", { name: "Preview voice" }).click();
    expect(command).toHaveBeenCalledWith({ type: "readback-preview" });
  });

  it("scans installed voices without installing anything and keeps the controls independent", async () => {
    const readback = state().readback!;
    const view = await render(
      <VoiceReadbackSettings state={state({ readback: { ...readback, voices: [] } })} />,
    );
    await expect.poll(() => command.mock.calls.length).toBe(1);
    expect(command).toHaveBeenCalledWith({ type: "readback-scan" });
    await expect.element(view.getByRole("button", { name: "Preview voice" })).toBeDisabled();
    await view.getByRole("switch", { name: "Include inline code" }).click();
    expect(command).toHaveBeenLastCalledWith({
      type: "readback-configure",
      preferences: { includeInlineCode: false },
    });
    await view.getByRole("switch", { name: "Include code blocks" }).click();
    expect(command).toHaveBeenLastCalledWith({
      type: "readback-configure",
      preferences: { includeCode: true },
    });
    await view.getByRole("switch", { name: "Read assistant replies aloud" }).click();
    expect(command).toHaveBeenLastCalledWith({
      type: "readback-configure",
      preferences: { enabled: false, acknowledged: true },
    });
  });

  it("does not preview a different voice when an explicit choice disappears", async () => {
    const readback = { ...state().readback!, voice: "missing" };
    const view = await render(<VoiceReadbackSettings state={state({ readback })} />);
    expect(view.getByText(/Selected voice unavailable/)).toBeVisible();
    expect(view.getByRole("button", { name: "Preview voice" })).toBeDisabled();
    await view.getByRole("button", { name: "Refresh voices" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({ type: "readback-scan" });
  });

  it.each([undefined, false])("configures Summary fallback from %s", async (saved) => {
    const profile = state({
      readback: {
        ...state().readback!,
        mode: "summary",
        ...(saved === undefined ? {} : { useChatModelFallback: saved }),
      },
    });
    const router = createRouter({
      routeTree: createRootRoute({ component: () => <VoiceReadbackSettings state={profile} /> }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const view = await render(<RouterProvider router={router} />);
    const toggle = view.getByRole("switch", { name: "Use chat model as fallback" });
    await expect.element(toggle).toHaveAttribute("aria-checked", String(saved ?? true));
    expect(view.getByText(/50 words or fewer/)).toBeVisible();
    expect(view.getByText(/provider.*usage limits/)).toBeVisible();
    await toggle.click();
    expect(command).toHaveBeenCalledExactlyOnceWith({
      type: "readback-configure",
      preferences: { useChatModelFallback: !(saved ?? true) },
    });
  });

  it("links to the exact model setting and distinguishes summary generation from playback", async () => {
    const profile = state({
      readback: { ...state().readback!, mode: "summary", status: "summarizing", job: "active" },
    });
    const router = createRouter({
      routeTree: createRootRoute({ component: () => <VoiceReadbackSettings state={profile} /> }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const view = await render(<RouterProvider router={router} />);
    await expect
      .element(view.getByRole("link", { name: "Text generation settings" }))
      .toHaveAttribute("href", "/settings/ai#text-generation-model");
    expect(view.getByText("Generating summary…")).toBeVisible();
    expect(view.getByRole("button", { name: "Refresh voices" })).toBeDisabled();
    await view.getByRole("button", { name: "Stop playback" }).click();
    expect(command).toHaveBeenCalledExactlyOnceWith({ type: "readback-stop", job: "active" });
  });

  it("shows a migration choice without enabling playback implicitly", async () => {
    const readback = state().readback!;
    const view = await render(
      <VoiceReadbackSettings state={state({ readback: { ...readback, acknowledged: false } })} />,
    );

    expect(view.getByText("Review the new readback setting")).toBeVisible();
    expect(command).not.toHaveBeenCalled();
    await view.getByRole("button", { name: "Keep dictation only" }).click();
    expect(command).toHaveBeenCalledWith({
      type: "readback-configure",
      preferences: { enabled: false, acknowledged: true },
    });
  });
});
