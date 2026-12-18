import { globalShortcut, Tray, Menu, nativeImage } from "electron";
import type { VoicePreferences, VoiceState } from "@bigbud/contracts/voice";

export class VoiceControls {
  private tray: Tray | null = null;
  private cancelBound = false;
  constructor(
    private icon: () => string | null | undefined,
    private toggle: () => void,
    private cancel: () => void,
    private configure: (patch: Partial<VoicePreferences>) => void,
    private setup: () => void,
    private quit: () => void,
  ) {}
  private closed = false;
  updateTray(p: VoicePreferences) {
    if (this.closed) return;
    if (!p.enabled || p.dictationEnabled === false || !p.global) {
      this.tray?.destroy();
      this.tray = null;
    } else if (!this.tray) {
      const path = this.icon();
      if (path) {
        const image = nativeImage.createFromPath(path);
        if (!image.isEmpty()) this.tray = new Tray(image.resize({ width: 18, height: 18 }));
      }
    }
  }
  refresh(state: VoiceState) {
    const p = state.preferences;
    if (!this.tray) return;
    this.tray.setToolTip("bigbud voice");
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: state.status === "idle" ? "Start dictation" : "Stop dictation",
          enabled: !p.paused && state.status !== "finalizing",
          click: this.toggle,
        },
        {
          label: p.paused ? "Resume voice" : "Pause voice",
          click: () => this.configure({ paused: !p.paused }),
        },
        {
          label: "Speech model",
          enabled: state.status === "idle",
          submenu: state.models
            .filter((a) => a.installed && a.id !== "speech-detector")
            .map((a) => ({
              type: "radio" as const,
              label: a.name,
              checked: p.model === a.id,
              enabled: a.compatible !== false && !state.scanning,
              click: () => this.configure({ model: a.id }),
            })),
        },
        {
          label: !p.activationAcknowledged
            ? "Choose Hold or Toggle…"
            : !p.paused && !state.shortcutActive
              ? "Check inactive voice shortcut…"
              : "Open Voice settings",
          click: this.setup,
        },
        { type: "separator" },
        { label: "Quit bigbud", click: this.quit },
      ]),
    );
  }
  recording(on: boolean) {
    if (on && !this.cancelBound) this.cancelBound = globalShortcut.register("Escape", this.cancel);
    if (!on && this.cancelBound) {
      globalShortcut.unregister("Escape");
      this.cancelBound = false;
    }
  }
  close() {
    this.closed = true;
    this.recording(false);
    this.tray?.destroy();
    this.tray = null;
  }
}
