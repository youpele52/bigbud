import "../../index.css";

import type { VoicePreferences, VoiceState } from "@bigbud/contracts/voice";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { VoiceShortcutControl } from "./VoiceShortcutControl";

const command = vi.fn(async (_command: unknown) => undefined);

function voiceState(
  overrides: Partial<Omit<VoiceState, "preferences">> & {
    preferences?: Partial<VoicePreferences>;
  } = {},
): VoiceState {
  const { preferences, ...stateOverrides } = overrides;
  return {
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
      ...preferences,
    },
    models: [],
    recommended: null,
    devices: [],
    microphone: "unknown",
    shortcutActive: false,
    shortcutStatus: "pending",
    shortcutSuggestions: ["Option+Shift+K"],
    shortcutMessage: null,
    shortcutPractice: null,
    settingsReadOnly: false,
    download: null,
    status: "idle",
    sessionId: null,
    scanning: false,
    error: null,
    externalDelivery: "copy",
    ...stateOverrides,
  };
}

beforeEach(() => {
  command.mockClear();
  window.desktopBridge = { voice: { command } } as never;
});

afterEach(() => {
  vi.useRealTimers();
  delete window.desktopBridge;
});

it("dismisses the upgrade without acknowledging or changing settings", async () => {
  const view = await render(
    <VoiceShortcutControl state={voiceState({ preferences: { activationAcknowledged: false } })} />,
  );
  try {
    await view.getByRole("button", { name: "Later" }).click();
    await expect.element(view.getByText("Voice shortcut behavior changed")).not.toBeInTheDocument();
    expect(command).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("records explicit migration mode choice", async () => {
  const view = await render(
    <VoiceShortcutControl state={voiceState({ preferences: { activationAcknowledged: false } })} />,
  );
  try {
    await expect.element(view.getByText("Voice shortcut behavior changed")).toBeVisible();
    await view.getByRole("button", { name: "Use Hold" }).click();
    expect(command).toHaveBeenCalledWith({
      type: "configure",
      preferences: { activation: "hold", activationAcknowledged: true },
    });
    expect(command).not.toHaveBeenCalledWith(
      expect.objectContaining({
        preferences: expect.objectContaining({ activationAcknowledged: false }),
      }),
    );
  } finally {
    await view.unmount();
  }
});

it("saves custom activation mode and a conflict suggestion only after explicit selection", async () => {
  const view = await render(<VoiceShortcutControl state={voiceState()} />);
  try {
    await view.getByRole("button", { name: "Tap to toggle" }).click();
    expect(command).toHaveBeenCalledWith({
      type: "configure",
      preferences: { activation: "toggle", activationAcknowledged: true },
    });

    await view.getByRole("button", { name: "Use Option+Shift+K" }).click();
    expect(command).toHaveBeenCalledWith({
      type: "configure",
      preferences: { shortcut: "Option+Shift+K" },
    });
  } finally {
    await view.unmount();
  }
});

it("disables Hold on Linux without changing the saved mode and allows explicit Toggle", async () => {
  const view = await render(
    <VoiceShortcutControl
      state={voiceState({
        shortcutHoldSupported: false,
        preferences: { activationAcknowledged: false },
      })}
    />,
  );
  try {
    await expect.element(view.getByRole("button", { name: "Use Hold" })).toBeDisabled();
    await expect.element(view.getByRole("button", { name: "Hold to talk" })).toBeDisabled();
    await expect
      .element(view.getByText(/microphone button still works in either mode/))
      .toBeVisible();
    expect(command).not.toHaveBeenCalled();

    await view.getByRole("button", { name: "Tap to toggle" }).click();
    expect(command).toHaveBeenCalledWith({
      type: "configure",
      preferences: { activation: "toggle", activationAcknowledged: true },
    });
  } finally {
    await view.unmount();
  }
});

it("offers recovery export while voice settings are read-only", async () => {
  const view = await render(
    <VoiceShortcutControl state={voiceState({ settingsReadOnly: true })} />,
  );
  try {
    await expect
      .element(view.getByText(/original voice.json bytes and a separate disabled v2 profile/))
      .toBeVisible();
    await expect.element(view.getByText(/does not change any originals/)).toBeVisible();
    await view.getByRole("button", { name: "Export voice recovery" }).click();
    expect(command).toHaveBeenCalledWith({ type: "export-recovery" });
  } finally {
    await view.unmount();
  }
});

it("starts microphone-free shortcut practice explicitly", async () => {
  const view = await render(<VoiceShortcutControl state={voiceState()} />);
  try {
    await view.getByRole("button", { name: "Practice shortcut" }).click();
    expect(command).toHaveBeenCalledWith({ type: "shortcut-practice", active: true });
    await expect
      .element(
        view.getByText("Check that the shortcut reaches this device; no microphone is used."),
      )
      .toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("splits the desktop shortcut row evenly and stacks on narrow screens", async () => {
  const layout = (width: number) => (
    <div style={{ width }}>
      <VoiceShortcutControl state={voiceState()} />
    </div>
  );
  const view = await render(layout(800));
  try {
    const record = view.getByRole("button", { name: "Record" }).element().getBoundingClientRect();
    const reset = view
      .getByRole("button", { name: "Reset", exact: true })
      .element()
      .getBoundingClientRect();
    const field = view
      .getByRole("textbox", { name: "Voice shortcut" })
      .element()
      .getBoundingClientRect();
    expect(field.right).toBeLessThan(record.left);
    expect(Math.abs(reset.right - record.left - field.width)).toBeLessThan(3);
    await view.rerender(layout(340));
    expect(
      view.getByRole("textbox", { name: "Voice shortcut" }).element().getBoundingClientRect()
        .bottom,
    ).toBeLessThan(
      view.getByRole("button", { name: "Record" }).element().getBoundingClientRect().top,
    );
  } finally {
    await view.unmount();
  }
});

it("clears recording suppression when focus leaves the recorder", async () => {
  const view = await render(<VoiceShortcutControl state={voiceState()} />);
  try {
    await view.getByRole("button", { name: "Record" }).click();
    const input = view.getByRole("textbox", { name: "Voice shortcut" });
    await expect.element(input).toHaveAttribute("data-keybinding-recorder", "");
    expect(command).toHaveBeenCalledWith({ type: "shortcut-recording", active: true });
    await view.getByRole("button", { name: "Practice shortcut" }).click();
    expect(command).toHaveBeenCalledWith({ type: "shortcut-recording", active: false });
    await expect.element(input).not.toHaveAttribute("data-keybinding-recorder");
    await expect.element(view.getByText("Recording canceled because focus changed.")).toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("clears recording suppression when recording times out", async () => {
  const originalSetTimeout = setTimeout.bind(globalThis);
  let expire: (() => void) | undefined;
  vi.spyOn(window, "setTimeout").mockImplementation((handler, delay, ...args) => {
    if (delay === 30_000 && typeof handler === "function") {
      expire = () => handler(...args);
      return originalSetTimeout(() => undefined, delay);
    }
    return originalSetTimeout(handler, delay, ...args);
  });
  const view = await render(<VoiceShortcutControl state={voiceState()} />);
  try {
    await view.getByRole("button", { name: "Record" }).click();
    const input = view.getByRole("textbox", { name: "Voice shortcut" });
    await expect.element(input).toHaveAttribute("data-keybinding-recorder", "");
    expect(command).toHaveBeenCalledWith({ type: "shortcut-recording", active: true });
    flushSync(() => expire?.());
    await expect
      .element(view.getByText("Shortcut recording timed out. Your saved shortcut is unchanged."))
      .toBeVisible();
    expect(command).toHaveBeenCalledWith({ type: "shortcut-recording", active: false });
    await expect.element(input).not.toHaveAttribute("data-keybinding-recorder");
  } finally {
    await view.unmount();
  }
});
