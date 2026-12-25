import "../../index.css";

import type { VoiceState } from "@bigbud/contracts/voice";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useVoiceStore } from "../../stores/voice/voice.store";
import { SettingsSearchProvider } from "./SettingsSearch.context";
import { VoiceSettingsPanel } from "./VoiceSettingsPanel";

const panel = (query: string) => (
  <SettingsSearchProvider query={query} terms={["Voice"]}>
    <VoiceSettingsPanel />
  </SettingsSearchProvider>
);

afterEach(() => {
  delete window.desktopBridge;
  useVoiceStore.setState({ state: null, available: false, error: null });
});

it("makes model preloading opt-in without starting dictation or downloading anything", async () => {
  const command = vi.fn(async (_command: unknown) => undefined);
  window.desktopBridge = { voice: { command } } as never;
  const state: VoiceState = {
    preferences: {
      enabled: true,
      global: false,
      paused: false,
      shortcut: "Alt+V",
      language: "en",
      model: "whisper",
      device: null,
      previewMain: true,
      previewFloaty: true,
      previewExternal: false,
      waveform: true,
      cleanup: "off",
    },
    models: [],
    recommended: null,
    devices: [],
    microphone: "denied",
    shortcutActive: false,
    download: null,
    status: "idle",
    sessionId: null,
    scanning: false,
    error: null,
    externalDelivery: "copy",
  };
  useVoiceStore.setState({ state, available: true });
  const view = await render(panel(""));
  const widths = view
    .getByRole("tab")
    .all()
    .map((tab) => tab.element().getBoundingClientRect().width);
  expect(widths).toHaveLength(3);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
  await expect
    .element(view.getByRole("tab", { name: "General" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(view.getByRole("switch", { name: "Activate bigbud voice" })).toBeVisible();
  await view.getByRole("tab", { name: "Text To Speech — Read aloud" }).click();
  await expect.element(view.getByRole("heading", { name: "Reading options" })).toBeVisible();
  await expect
    .element(view.getByRole("heading", { name: "Speech to text models" }))
    .not.toBeInTheDocument();
  await view.getByRole("tab", { name: "Speech To Text — Dictation" }).click();
  await expect.element(view.getByRole("heading", { name: "Speech to text models" })).toBeVisible();
  await view.rerender(panel("Speaking rate"));
  await expect.element(view.getByText("Speaking rate")).toBeVisible();
  await view.rerender(panel(""));
  await expect
    .element(view.getByRole("tab", { name: "Speech To Text — Dictation" }))
    .toHaveAttribute("aria-selected", "true");
  const preload = view.getByRole("switch", { name: "Preload speech model" });
  await expect.element(preload).not.toBeChecked();
  expect(view.getByText(/uses extra memory but leaves the microphone off/i)).toBeVisible();
  await preload.click();
  expect(command.mock.calls).toEqual([
    [{ type: "scan" }],
    [{ type: "configure", preferences: { preloadModel: true } }],
  ]);
  const enabled = { ...state, preferences: { ...state.preferences, preloadModel: true } };
  useVoiceStore.setState({ state: enabled });
  await expect.element(preload).toBeChecked();
  await preload.click();
  expect(command).toHaveBeenLastCalledWith({
    type: "configure",
    preferences: { preloadModel: false },
  });
  useVoiceStore.setState({ state: { ...enabled, status: "starting" } });
  await expect.element(preload).toBeDisabled();
  useVoiceStore.setState({ state: { ...enabled, settingsReadOnly: true } });
  await expect.element(preload).toBeDisabled();
});
