import "../../index.css";

import type { VoiceState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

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
      includePaths: false,
      includeUrls: false,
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

  it("keeps Full prose defaults and uses only discovered native voices", async () => {
    const view = await render(<VoiceReadbackSettings state={state()} />);

    expect(view.getByRole("combobox", { name: "Reading mode" })).toMatchTextContent("full");
    expect(view.getByRole("combobox", { name: "Readback voice" })).toBeVisible();
    expect(view.getByRole("switch", { name: "Include code" })).not.toBeChecked();
    expect(view.getByRole("switch", { name: "Include paths" })).not.toBeChecked();
    expect(view.getByRole("switch", { name: "Include URLs" })).not.toBeChecked();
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
    await view.getByRole("switch", { name: "Include code" }).click();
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
