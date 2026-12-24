import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { VoiceState } from "@bigbud/contracts/voice";
import { VoiceShortcutControl } from "./VoiceShortcutControl";

const state: VoiceState = {
  preferences: {
    enabled: true,
    global: true,
    paused: false,
    shortcut: "Option+K",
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
  models: [],
  recommended: null,
  devices: [],
  microphone: "unknown",
  shortcutActive: false,
  shortcutStatus: "conflict",
  shortcutSuggestions: ["Option+Shift+K"],
  shortcutMessage: "Choose another local shortcut.",
  shortcutPractice: null,
  settingsReadOnly: false,
  download: null,
  status: "idle",
  sessionId: null,
  scanning: false,
  error: null,
  externalDelivery: "copy",
};

it("shows the saved device binding, mode instructions, and explicit conflict recovery", () => {
  const markup = renderToStaticMarkup(<VoiceShortcutControl state={state} />);
  expect(markup).toContain("Hold to talk");
  expect(markup).toContain("release the main key to stop");
  expect(markup).toContain("Option+K");
  expect(markup).toContain("Shortcut is already in use");
  expect(markup).toContain("Use Option+Shift+K");
  expect(markup).toContain("unverified until checked");
});

it("keeps a legacy enabled profile disarmed until an explicit mode choice", () => {
  const markup = renderToStaticMarkup(
    <VoiceShortcutControl
      state={{
        ...state,
        preferences: { ...state.preferences, activationAcknowledged: false },
        shortcutStatus: "pending",
      }}
    />,
  );
  expect(markup).toContain("Voice shortcut behavior changed");
  expect(markup).toContain("Use Hold");
  expect(markup).toContain("Keep Toggle");
  expect(markup).toContain("Later");
});
