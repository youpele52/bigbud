import type { VoiceState } from "@bigbud/contracts/voice";
import { describe, expect, it } from "vitest";

import { setupStepForReason, voiceSetupReason } from "./voiceReadiness.logic";

function state(overrides: Partial<VoiceState> = {}): VoiceState {
  return {
    preferences: {
      enabled: true,
      global: false,
      paused: false,
      shortcut: "Alt+V",
      language: "en",
      model: "model-en",
      device: null,
      previewMain: true,
      previewFloaty: true,
      previewExternal: false,
      waveform: true,
      cleanup: "off",
    },
    models: [
      {
        id: "model-en",
        name: "English",
        bytes: 1,
        languages: ["English"],
        live: false,
        installed: true,
        external: false,
        license: "Test",
        repository: "https://example.test/model",
      },
      {
        id: "speech-detector",
        name: "Detector",
        bytes: 1,
        languages: [],
        live: false,
        installed: true,
        external: false,
        license: "Test",
        repository: "https://example.test/detector",
      },
    ],
    recommended: null,
    devices: [],
    microphone: "granted",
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

describe("voice start readiness", () => {
  it("keeps an installed runtime-dependent model unavailable until its runtime is installed", () => {
    const runtimeMissing = state();
    runtimeMissing.models[0]!.runtimeRequired = true;
    runtimeMissing.runtime = { version: "1.2.3", bytes: 1, installed: false };

    expect(voiceSetupReason(runtimeMissing)).toBe("runtime-not-installed");
    expect(setupStepForReason(voiceSetupReason(runtimeMissing))).toBe("models");

    runtimeMissing.runtime.installed = true;
    expect(voiceSetupReason(runtimeMissing)).toBeNull();
  });

  it("routes an installed selected model with a missing detector to model repair", () => {
    const incomplete = state({
      models: state().models.filter((model) => model.id !== "speech-detector"),
    });
    expect(voiceSetupReason(incomplete)).toBe("detector-not-installed");
    expect(setupStepForReason(voiceSetupReason(incomplete))).toBe("models");
  });

  it("never starts while disabled or paused", () => {
    expect(
      voiceSetupReason(state({ preferences: { ...state().preferences, enabled: false } })),
    ).toBe("disabled");
    expect(voiceSetupReason(state({ preferences: { ...state().preferences, paused: true } }))).toBe(
      "paused",
    );
  });

  it("keeps dictation unavailable when independently switched off", () => {
    const disabled = state({
      preferences: { ...state().preferences, dictationEnabled: false },
    });
    expect(voiceSetupReason(disabled)).toBe("dictation-disabled");
  });

  it("routes a missing selected model to model selection", () => {
    const missing = state({
      preferences: { ...state().preferences, model: "missing-model" },
    });
    expect(voiceSetupReason(missing)).toBe("model-not-installed");
    expect(setupStepForReason(voiceSetupReason(missing))).toBe("models");
  });

  it("routes incompatible installed models to language and model selection", () => {
    const current = state();
    current.models[0]!.compatible = false;
    expect(setupStepForReason(voiceSetupReason(current))).toBe("models");
  });

  it("routes denied microphone permission to the microphone step instead of starting", () => {
    const denied = state({ microphone: "permission-denied" });
    expect(voiceSetupReason(denied)).toBe("microphone-denied");
    expect(setupStepForReason(voiceSetupReason(denied))).toBe("microphone");
  });
});
