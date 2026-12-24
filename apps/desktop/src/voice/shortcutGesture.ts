import { randomUUID } from "node:crypto";
import { BrowserWindow, type WebContents } from "electron";
import type { VoiceState } from "@bigbud/contracts/voice";
import type { VoiceSessions } from "./session";
import { sendVoice, type KeyboardGesture } from "./session.types";

interface Press {
  activationId: string;
  token: string;
  hold: boolean;
  owner?: WebContents;
  editor?: string;
  renew?: () => void;
  awaiting: boolean;
}

export class ShortcutGestures {
  private press: Press | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private state: VoiceState,
    private sessions: VoiceSessions,
    private setup: () => void,
  ) {}
  private gesture(press: Press): KeyboardGesture {
    return {
      token: press.token,
      hold: press.hold,
      valid: () => this.press === press,
      confirm: (renew) => {
        if (this.press === press) press.renew = renew;
      },
    };
  }
  accept(sender: WebContents, token: string) {
    const p = this.press;
    if (
      !p ||
      !p.awaiting ||
      p.token !== token ||
      p.owner !== sender ||
      this.sessions.focus.get(sender.id) !== p.editor ||
      !sender.isFocused()
    )
      return null;
    p.awaiting = false;
    clearTimeout(this.timer);
    return this.gesture(p);
  }
  down(activationId: string, local?: WebContents) {
    if (this.state.status !== "idle") {
      if (this.state.preferences.activation === "toggle" && this.sessions.keyboardToggleActive())
        this.sessions.stop();
      return;
    }
    if (this.press?.awaiting) return;
    const win = BrowserWindow.getFocusedWindow();
    const sender = local ?? win?.webContents;
    const editor = sender && this.sessions.focus.get(sender.id);
    if (local && !editor && !this.sessions.textTargets.has(local.id)) return;
    const selected = this.state.preferences.model;
    if (
      !selected ||
      !this.state.models.some((m) => m.id === selected && m.installed && m.compatible !== false) ||
      !this.state.models.some((m) => m.id === "speech-detector" && m.installed)
    ) {
      this.setup();
      return;
    }
    const press: Press = {
      activationId,
      token: randomUUID(),
      hold: this.state.preferences.activation !== "toggle",
      awaiting: false,
    };
    this.press = press;
    if (sender && editor) {
      press.owner = sender;
      press.editor = editor;
      press.awaiting = true;
      this.timer = setTimeout(() => {
        if (this.press === press && press.awaiting) this.cancel();
      }, 1500);
      sendVoice(sender, { type: "shortcut", owner: editor, activationId: press.token });
    } else {
      // A local press from a terminal pane ends on window blur, like a composer press.
      if (local) press.owner = local;
      void this.sessions.start(null, randomUUID(), false, false, this.gesture(press)).catch(() => {
        if (this.press === press) {
          this.cancel();
          this.setup();
        }
      });
    }
  }
  event(kind: string, id: string) {
    const p = this.press;
    if (!p || p.activationId !== id) return;
    if (kind === "held") {
      const renew = p.renew;
      delete p.renew;
      renew?.();
    } else if (kind === "cancelled") this.cancel();
    else if (kind === "released" && p.hold) {
      this.press = null;
      clearTimeout(this.timer);
      this.sessions.endGesture(p.token, false);
    }
  }
  blur(sender: WebContents) {
    if (
      this.press?.owner === sender &&
      (this.press.awaiting || (!this.state.preferences.global && this.press.hold))
    )
      this.cancel();
  }
  cancel() {
    clearTimeout(this.timer);
    const p = this.press;
    this.press = null;
    if (p) this.sessions.endGesture(p.token, true);
  }
}
