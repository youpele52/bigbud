import "../../index.css";

import type { VoiceState } from "@bigbud/contracts/voice";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useVoiceStore } from "../../stores/voice/voice.store";
import { VoiceSettingsPanel } from "./VoiceSettingsPanel";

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
  const view = await render(<VoiceSettingsPanel />);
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
