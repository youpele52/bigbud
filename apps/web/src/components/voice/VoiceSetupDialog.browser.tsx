import "../../index.css";

import type { VoiceState } from "@bigbud/contracts/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useVoiceStore } from "../../stores/voice/voice.store";
import { VoiceSetupDialog } from "./VoiceSetupDialog";

const command = vi.fn(async (_command: unknown) => undefined);

function state(enabled: boolean, paused = false): VoiceState {
  return {
    preferences: {
      enabled,
      dictationEnabled: true,
      global: false,
      paused,
      shortcut: "Alt+V",
      activation: "hold",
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
      enabled: false,
      acknowledged: false,
      mode: "full",
      voice: null,
      rate: 1,
      includeCode: false,
      includePaths: false,
      includeUrls: false,
      voices: [],
      status: "idle",
    },
    models: [],
    recommended: null,
    devices: [],
    microphone: "unknown",
    shortcutActive: false,
    download: null,
    status: "idle",
    sessionId: null,
    scanning: false,
    error: null,
    externalDelivery: "copy",
  };
}

async function reachFinish(fromScope: boolean) {
  const view = await render(<VoiceSetupDialog />);
  if (fromScope) await view.getByRole("button", { name: "Continue" }).click();
  for (let i = 0; i < 3; i += 1) await view.getByRole("button", { name: "Next" }).click();
  return view;
}

describe("VoiceSetupDialog activation", () => {
  beforeEach(() => {
    command.mockClear();
    window.desktopBridge = {
      voice: { command, subscribe: () => () => undefined },
    } as never;
  });

  afterEach(() => {
    delete window.desktopBridge;
    useVoiceStore.setState({ state: null, available: false, setupOpen: false, error: null });
  });

  it("discloses spoken replies and explicitly activates dictation and playback when voice is off", async () => {
    useVoiceStore.setState({ state: state(false), available: true, setupOpen: true });

    const view = await reachFinish(true);

    expect(view.getByText(/dictation and reading assistant replies aloud/i)).toBeVisible();
    await view.getByRole("button", { name: "Enable bigbud voice" }).click();
    expect(command).toHaveBeenLastCalledWith({
      type: "activate-voice",
      preferences: {
        dictationEnabled: true,
        paused: false,
        activation: "hold",
        activationAcknowledged: true,
      },
    });
  });

  it("offers Nigerian Pidgin by name and keeps model download explicit", async () => {
    const voice = state(true);
    voice.models = [
      {
        id: "tok234-mini",
        name: "Tok234 Mini",
        bytes: 139_697_184,
        languages: ["en-NG", "en", "pcm", "ha", "ig", "yo"],
        live: true,
        installed: false,
        external: false,
        license: "CC BY-NC-SA 4.0 (non-commercial use only)",
        repository: "https://huggingface.co/Ray-Tala/Tok234-Mini-GGUF",
      },
    ];
    voice.recommended = "tok234-mini";
    useVoiceStore.setState({ state: voice, available: true, setupOpen: true });
    const view = await render(<VoiceSetupDialog />);
    await expect.element(view.getByText(/non-commercial use only/)).toBeVisible();
    await view.getByLabelText("Dictation language").click();
    await view.getByRole("option", { name: "Nigerian Pidgin" }).click();
    expect(command).toHaveBeenCalledWith({ type: "configure", preferences: { language: "pcm" } });
    expect(command).not.toHaveBeenCalledWith(expect.objectContaining({ type: "install" }));
  });

  it("uses configure for an already enabled profile without changing readback acknowledgement", async () => {
    useVoiceStore.setState({ state: state(true), available: true, setupOpen: true });

    const view = await reachFinish(false);
    await view.getByRole("button", { name: "Enable bigbud voice" }).click();

    expect(command).toHaveBeenLastCalledWith({
      type: "configure",
      preferences: {
        dictationEnabled: true,
        paused: false,
        activation: "hold",
        activationAcknowledged: true,
      },
    });
  });
});
