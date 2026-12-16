import { randomUUID } from "node:crypto";
import { availablePackageMemory } from "./packageMemory";
import { BrowserWindow, Notification, systemPreferences, type WebContents } from "electron";
import type { VoiceState, VoiceEvent } from "@bigbud/contracts/voice";
import type { VoiceWorker } from "./worker";
import type { VoicePackages } from "./packages";
import type { VoiceCleanup } from "./cleanup";
import { Indicator, offerCopy } from "./indicator";
import { captureTarget } from "./target";

export function sendVoice(owner: WebContents, event: VoiceEvent) {
  if (!owner.isDestroyed()) owner.send("voice:event", event);
}
export interface KeyboardGesture {
  token: string;
  hold: boolean;
  valid: () => boolean;
  confirm: (renew: () => void) => void;
}
interface Session {
  id: string;
  owner: WebContents | null;
  worker: VoiceWorker;
  indicator?: Indicator;
  target?: ReturnType<typeof captureTarget>;
  preview: boolean;
  grant: string | null;
  finalReceived?: boolean;
  gesture?: KeyboardGesture;
  submitted?: boolean;
  challenge?: number;
  release: () => void;
}
export class VoiceSessions {
  private active: Session | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private discard: (() => void) | undefined;
  readonly focus = new Map<number, string>();
  constructor(
    private state: VoiceState,
    private worker: VoiceWorker,
    private targetPath: string,
    private publish: () => void,
    private escape: (on: boolean) => void,
    private setup: () => void,
    private cleanup?: VoiceCleanup,
    private silencePlayback?: () => Promise<void>,
    private packages?: VoicePackages,
  ) {}
  useOriginal(owner: WebContents, id: string) {
    if (this.active?.owner === owner && this.active.id === id) this.cleanup?.original();
  }
  private arm(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.active?.worker === this.worker) this.worker.close();
      this.state.models = [];
      this.fail("Voice session timed out. Reopen setup to rescan installed models.");
    }, ms);
  }
  private clear() {
    const session = this.active;
    this.active = null;
    this.cleanup?.cancel();
    clearTimeout(this.timer);
    this.escape(false);
    session?.release();
    session?.indicator?.close();
    session?.target?.close();
    this.state.warmingUp = false;
    this.state.sessionId = null;
    this.state.status = "idle";
    this.publish();
  }
  fail(message: string) {
    const session = this.active;
    if (!session) return;
    this.state.error = message;
    if (session.owner) sendVoice(session.owner, { type: "error", id: session.id, message });
    else if (Notification.isSupported())
      new Notification({ title: "bigbud voice", body: message }).show();
    this.clear();
  }
  async start(
    owner: WebContents | null,
    id: string,
    practice = false,
    compact = false,
    gesture?: KeyboardGesture,
  ) {
    if (this.state.settingsReadOnly || (gesture && !gesture.valid()))
      throw new Error("Voice activation unavailable.");
    if (this.active) throw new Error("Already dictating");
    if (this.state.download) throw new Error("Finish the voice download before dictating.");
    const p = this.state.preferences;
    if (p.dictationEnabled === false || (!practice && (!p.enabled || p.paused)))
      throw new Error("Enable bigbud voice and dictation first.");
    if (
      !p.model ||
      p.model === "speech-detector" ||
      !this.state.models.some((a) => a.id === p.model && a.installed && a.compatible !== false) ||
      !this.state.models.some((a) => a.id === "speech-detector" && a.installed)
    )
      throw new Error("Choose a verified speech model and install the detector first.");
    if (
      process.platform === "darwin" &&
      systemPreferences.getMediaAccessStatus("microphone") !== "granted"
    )
      throw new Error("Allow microphone access in Voice settings.");
    const pack = this.state.models.find((model) => model.id === p.model && model.runtimeRequired);
    if (pack && (!this.packages || !this.state.runtime?.installed))
      throw new Error("Install the voice runtime first.");
    const pending = new AbortController();
    const preview = owner
      ? practice || (compact ? p.previewFloaty : p.previewMain)
      : p.previewExternal;
    const cancel = () => {
      if (this.active === session) this.cancel();
    };
    const session: Session = {
      owner,
      id,
      worker: this.worker,
      ...(gesture ? { gesture } : {}),
      grant: practice || pack || p.language !== "en" ? null : (this.cleanup?.grant(!owner) ?? null),
      preview,
      release: () => {
        pending.abort();
        if (pack) void this.packages?.stop().catch(() => {});
        owner?.off("destroyed", cancel);
        owner?.off("did-navigate", cancel);
        owner?.off("render-process-gone", cancel);
      },
    };
    this.discard?.();
    this.active = session;
    this.state.status = "starting";
    this.state.sessionId = id;
    this.state.error = null;
    owner?.once("destroyed", cancel);
    owner?.once("did-navigate", cancel);
    owner?.once("render-process-gone", cancel);
    this.publish();
    this.arm(45_000);
    try {
      if (this.silencePlayback) {
        await this.silencePlayback();
        if (this.active !== session) return;
        if (gesture && !gesture.valid()) return this.cancel();
      }
      if (!owner) {
        const indicator = new Indicator();
        session.indicator = indicator;
        if (this.state.externalDelivery === "automatic" && !BrowserWindow.getFocusedWindow()) {
          session.target = captureTarget(this.targetPath, () => indicator.text(""), cancel);
          const captured = await session.target.captured;
          if (this.active !== session) return;
          if (captured === "secure") {
            this.clear();
            return;
          }
        }
        await indicator.open(
          () => (this.state.cleaning ? this.cleanup?.original() : this.stop()),
          cancel,
        );
      }
      if (this.active !== session) return;
      this.escape(true);
      if (pack && this.packages) {
        session.worker = await this.packages.prepare(
          pack,
          pending.signal,
          (e) => this.handle(e),
          (message) => {
            if (this.active === session) this.fail(message);
          },
        );
        if (this.active !== session) return;
        if (gesture && !gesture.valid()) return this.cancel();
      }
      const freeRam = pack ? await availablePackageMemory() : undefined;
      if (this.active !== session) return;
      const current = () => this.active === session && (!gesture || gesture.valid());
      await session.worker.send(
        {
          ...(gesture?.hold ? { holdId: gesture.token } : {}),
          type: "start",
          id,
          model: p.model,
          language: p.language,
          device: p.device,
          ...(pack ? { freeRam } : {}),
          cleanup: !practice && !pack && p.cleanup === "local",
          live: preview,
        },
        current,
      );
      session.submitted = true;
    } catch (error) {
      if (this.active !== session) return;
      this.fail("Voice could not start.");
      throw error;
    }
  }
  toggle() {
    if (this.active) {
      this.stop();
      return;
    }
    const win = BrowserWindow.getFocusedWindow();
    const owner = win && this.focus.get(win.webContents.id);
    if (win && owner) {
      sendVoice(win.webContents, { type: "shortcut", owner });
      return;
    }
    if (
      !this.state.preferences.model ||
      !this.state.models.some((m) => m.installed && m.id === "speech-detector") ||
      !this.state.models.some((m) => m.installed && m.id === this.state.preferences.model)
    ) {
      this.setup();
      return;
    }
    void this.start(null, randomUUID()).catch(() => this.setup());
  }
  keyboardToggleActive() {
    return this.active?.gesture?.hold === false;
  }
  endGesture(token: string, cancel: boolean) {
    const s = this.active;
    if (!s || s.gesture?.token !== token) return;
    if (cancel || !s.submitted) this.cancel();
    else this.stop();
  }
  control(owner: WebContents, id: string, stop: boolean) {
    if (this.active?.owner !== owner || this.active.id !== id) return;
    if (stop) this.stop();
    else this.cancel();
  }
  stop() {
    const s = this.active;
    if (!s || this.state.status === "finalizing") return;
    if (
      this.state.status === "starting" &&
      !this.state.warmingUp &&
      !(s.gesture?.hold && s.submitted)
    ) {
      this.cancel();
      return;
    }
    this.state.warmingUp = false;
    this.state.status = "finalizing";
    s.indicator?.update("Processing…");
    this.arm(60_000);
    this.publish();
    void s.worker
      .send({ type: "stop", id: s.id, ...(s.gesture?.hold ? { holdId: s.gesture.token } : {}) })
      .catch(() => {
        if (this.active === s) this.fail("Voice could not finish.");
      });
  }
  cancel() {
    this.discard?.();
    this.discard = undefined;
    const s = this.active;
    if (!s) return;
    if (s.owner) sendVoice(s.owner, { type: "cancelled", id: s.id });
    this.clear();
    if (s.submitted && s.worker === this.worker)
      void s.worker
        .send({ type: "cancel", id: s.id, ...(s.gesture?.hold ? { holdId: s.gesture.token } : {}) })
        .catch(() => this.worker.close());
  }
  handle(e: Record<string, unknown>) {
    const s = this.active;
    if (!s || s.id !== e.id) return;
    const { id, owner } = s;
    if (e.type === "hold-challenge") {
      const gesture = s.gesture;
      const challenge = e.challenge;
      if (
        !gesture?.hold ||
        e.holdId !== gesture.token ||
        !gesture.valid() ||
        this.state.status === "finalizing" ||
        typeof challenge !== "number" ||
        !Number.isSafeInteger(challenge) ||
        challenge <= (s.challenge ?? 0)
      )
        return;
      s.challenge = challenge;
      gesture.confirm(() => {
        const valid = () =>
          this.active === s &&
          s.challenge === challenge &&
          gesture.valid() &&
          this.state.status !== "finalizing";
        if (valid())
          void s.worker
            .send({ type: "hold-renew", id, holdId: gesture.token, challenge }, valid)
            .catch(() => {
              if (valid()) this.cancel();
            });
      });
      return;
    }
    if (e.type === "capture-ready" && this.state.status === "starting") {
      this.state.warmingUp = true;
      this.publish();
      s.indicator?.update("Recording · warming up…");
      return;
    }
    if (
      e.type === "listening" &&
      (this.state.status === "starting" || this.state.status === "listening")
    ) {
      if (e.live === false && s.preview) {
        if (owner) sendVoice(owner, { type: "partial", id, stable: "", tentative: "" });
        else s.indicator?.text("");
      }
      this.state.warmingUp = false;
      this.state.status = "listening";
      this.arm(310_000);
      s.indicator?.update("Listening");
      this.publish();
    } else if (
      e.type === "level" &&
      typeof e.level === "number" &&
      this.state.preferences.waveform
    ) {
      if (owner) sendVoice(owner, { type: "level", id, level: e.level });
      else s.indicator?.meter(e.level);
    } else if (
      e.type === "partial" &&
      s.preview &&
      this.state.status === "listening" &&
      typeof e.stable === "string" &&
      typeof e.tentative === "string"
    ) {
      if (owner)
        sendVoice(owner, { type: "partial", id, stable: e.stable, tentative: e.tentative });
      else if (s.target?.ready()) s.indicator?.text(e.stable + e.tentative);
    } else if (e.type === "cancelled") {
      if (owner) sendVoice(owner, { type: "cancelled", id });
      this.clear();
    } else if (e.type === "error")
      this.fail(typeof e.message === "string" ? e.message : "Voice failed.");
    else if (e.type === "cleaned" && typeof e.text === "string") this.cleanup?.cleaned(id, e.text);
    else if (e.type === "final" && typeof e.text === "string" && !s.finalReceived) {
      s.finalReceived = true;
      if (!e.text.trim()) {
        if (owner) sendVoice(owner, { type: "cancelled", id });
        this.clear();
        return;
      }
      const finish = (text: string) => {
        if (this.active !== s) return;
        if (owner) {
          sendVoice(owner, { type: "final", id, text });
          this.clear();
        } else void this.finishExternal(s, text);
      };
      if (
        s.grant &&
        this.cleanup?.begin({
          id,
          text: e.text,
          raw: e.raw,
          candidates: e.candidates,
          external: !owner,
          fingerprint: s.grant,
          valid: () =>
            this.active === s &&
            (owner ? !owner.isDestroyed() && owner.isFocused() : s.target?.ready() === true),
          finish,
        })
      ) {
        s.indicator?.update("Cleaning up…");
        return;
      }
      finish(e.text);
    }
  }
  private async finishExternal(s: Session, text: string) {
    if (!s.indicator) return;
    s.indicator.close();
    delete s.indicator;
    const inserted = await s.target?.insert(text);
    if (this.active !== s) return;
    this.clear();
    if (!inserted) this.discard = offerCopy(text);
  }
}
