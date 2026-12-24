import { randomUUID } from "node:crypto";
import { changeShortcutMode } from "./shortcutCoordinator.mode";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@bigbud/shared/keybindings/defaults";
import { Schema } from "effect";
import type { Input, WebContents } from "electron";
import { ResolvedKeybindingsConfig } from "@bigbud/contracts/server/keybindings.ts";
import type { VoicePreferences, VoiceState } from "@bigbud/contracts/voice";
import {
  matchesVoiceShortcut,
  shortcutConflict,
  shortcutIdentity,
  shortcutSuggestions,
} from "./shortcut";
import { reportShortcutStatus } from "./shortcutCoordinator.status";
import { ShortcutBroker, RegistrationError, registrationError } from "./shortcutBroker";
import type { ShortcutGestures } from "./shortcutGesture";

type Broker = Pick<
  ShortcutBroker,
  "bind" | "commit" | "rollback" | "armLocal" | "observe" | "close"
>;
type Factory = (event: (value: Record<string, unknown>) => void, failed: () => void) => Broker;
interface Registration {
  generation: number;
  preferences: VoicePreferences;
  broker?: Broker;
  verified: boolean;
}
function equivalent(a: VoicePreferences, b: VoicePreferences) {
  return (
    a.global === b.global &&
    a.activation === b.activation &&
    shortcutIdentity(a.shortcut) === shortcutIdentity(b.shortcut)
  );
}
export class ShortcutCoordinator {
  private generation = 0;
  private active: Registration | undefined;
  private candidate: Broker | undefined;
  private rules: ResolvedKeybindingsConfig = DEFAULT_RESOLVED_KEYBINDINGS;
  private contextRevision = 0;
  private busy = false;
  private down: string | undefined;
  private suppressed = false;
  private practice = false;
  private temporary = false;
  private timeout: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private suspended = false;
  private suspensionRevision = 0;
  suspend() {
    this.suspensionRevision++;
    this.suspended = true;
    this.resetInteraction();
    this.candidate?.close();
    this.disarm();
    this.reportActive();
  }
  async resume() {
    this.suspended = false;
    if (!this.state.preferences.activationAcknowledged) {
      this.disarm();
      this.reportActive();
      if (this.state.preferences.enabled) this.state.shortcutStatus = "pending";
      this.publish();
      return;
    }
    await this.configure(
      this.state.preferences,
      () => {},
      () => !this.closed && !this.suspended,
    );
    this.publish();
  }
  constructor(
    private state: VoiceState,
    private gestures: ShortcutGestures,
    private publish: () => void,
    private make: Factory,
  ) {}
  context(input: unknown, revision: number) {
    if (!Number.isSafeInteger(revision) || revision <= this.contextRevision) return null;
    if (!Array.isArray(input) || input.length > 256 || JSON.stringify(input).length > 262144)
      throw new Error("Invalid binding context");
    const decoded = Schema.decodeUnknownSync(ResolvedKeybindingsConfig)(input);
    const rules = decoded.length ? decoded : DEFAULT_RESOLVED_KEYBINDINGS;
    this.contextRevision = revision;
    this.rules = rules;
    if (this.active) this.reportActive();
    return rules;
  }
  private reportActive() {
    reportShortcutStatus(
      this.state,
      this.active?.preferences,
      this.active?.verified,
      this.rules,
      this.publish,
    );
  }
  private failed(error: unknown, p: VoicePreferences) {
    const failure = error instanceof RegistrationError ? error : registrationError("unavailable");
    this.state.shortcutActive = !!this.active?.verified;
    this.state.shortcutStatus = failure.reason;
    this.state.shortcutMessage =
      failure.message + (this.active?.verified ? " Your previous shortcut is still active." : "");
    this.state.shortcutSuggestions = shortcutSuggestions(p.shortcut, this.rules);
    this.publish();
  }
  get updating() {
    return this.busy;
  }
  private async prepare(p: VoicePreferences): Promise<Registration> {
    const generation = ++this.generation;
    const conflict = shortcutConflict(p.shortcut, this.rules);
    if (conflict === "reserved") throw registrationError("reserved");
    if (conflict)
      throw new RegistrationError("conflict", `Already assigned to ${conflict} in bigbud.`);
    if (!p.global && p.activation === "toggle")
      return { preferences: p, generation, verified: true };
    const registration: Registration = {
      preferences: p,
      generation,
      verified: !p.global || process.platform !== "linux",
    };
    const broker = this.make(
      (e) => this.event(registration.generation, e),
      () => {
        if (this.active === registration) {
          this.disarm();
          this.failed(registrationError("unavailable"), registration.preferences);
        }
      },
    );
    registration.broker = broker;
    this.candidate = broker;
    if (p.global) await broker.bind(p, generation);
    else await broker.armLocal(p, generation);
    return registration;
  }
  async configure(
    p: VoicePreferences,
    save: () => void,
    current: () => boolean = () => true,
    retry = false,
  ) {
    if (this.closed || this.busy) throw new Error("Voice shortcut update in progress.");
    if (this.practice || this.suppressed) this.resetInteraction();
    const before = this.active;
    if (!p.activationAcknowledged && p.dictationEnabled !== false) {
      if (p !== this.state.preferences) save();
      this.disarm();
      this.reportActive();
      if (p.enabled) this.state.shortcutStatus = "pending";
      return;
    }
    if (!p.enabled || p.dictationEnabled === false || p.paused || this.state.settingsReadOnly) {
      save();
      this.disarm();
      this.reportActive();
      return;
    }
    if (before && equivalent(before.preferences, p) && !retry) {
      save();
      this.reportActive();
      return;
    }
    const suspensionRevision = this.suspensionRevision;
    const isCurrent = () =>
      current() &&
      !this.closed &&
      !this.suspended &&
      suspensionRevision === this.suspensionRevision;
    this.busy = true;
    this.state.shortcutStatus = "pending";
    this.publish();
    try {
      if (
        before &&
        p.global &&
        before.preferences.global &&
        shortcutIdentity(before.preferences.shortcut) === shortcutIdentity(p.shortcut)
      ) {
        if (before.preferences.activation !== p.activation) {
          // Reserve a second generation for restoring the previous mode after a failed save.
          const gen = this.generation + 1;
          this.generation += 2;
          this.gestures.cancel();
          this.down = undefined;
          await changeShortcutMode(
            before,
            before.broker!,
            p,
            gen,
            () => isCurrent() && this.active === before && this.state.status === "idle",
            save,
            () => {
              if (this.active === before) this.disarm();
            },
          );
        } else save();
        this.reportActive();
        return;
      }
      let next: Registration;
      try {
        next = await this.prepare(p);
      } catch (error) {
        if (
          !before &&
          isCurrent() &&
          p.shortcut === this.state.preferences.shortcut &&
          !this.state.preferences.enabled
        ) {
          save();
          this.failed(error, p);
          return;
        }
        throw error;
      }
      if (!isCurrent() || this.state.status !== "idle")
        throw new Error("Voice window, suspension or recording changed.");
      if (next.broker && p.global) await next.broker.commit(next.generation);
      if (!isCurrent() || this.state.status !== "idle")
        throw new Error("Voice window or suspension changed.");
      save();
      this.gestures.cancel();
      this.down = undefined;
      this.active = next;
      this.candidate = undefined;
      before?.broker?.close();
      this.reportActive();
    } catch (error) {
      if (!this.closed && isCurrent()) this.failed(error, p);
      throw error;
    } finally {
      this.candidate?.close();
      this.candidate = undefined;
      this.busy = false;
    }
  }
  private event(generation: number, e: Record<string, unknown>) {
    const a = this.active;
    if (
      !a ||
      a.generation !== generation ||
      e.generation !== generation ||
      typeof e.activationId !== "string" ||
      !e.activationId
    )
      return;
    const id = e.activationId;
    if (e.type === "pressed" && a.preferences.global) {
      this.press(id);
      return;
    }
    if (this.down !== id) return;
    if (e.type === "released" || e.type === "cancelled") {
      this.down = undefined;
      if (this.practice) {
        this.endPractice(e.type === "released");
        return;
      }
    }
    if (!this.practice && typeof e.type === "string") this.gestures.event(e.type, id);
  }
  private press(id: string, local?: WebContents) {
    if (this.closed || this.busy || this.suppressed || this.down || !this.active) return;
    this.down = id;
    if (this.practice) {
      this.state.shortcutPractice = "pressed";
      this.publish();
      return;
    }
    if (this.active.verified) this.gestures.down(id, local);
  }
  input(sender: WebContents, input: Input, hasEditor: boolean) {
    const a = this.active;
    if (!a || this.suppressed || this.busy) return false;
    const p = a.preferences;
    if (p.global) return false;
    if (this.down && input.type === "keyUp" && input.code === this.localCode) {
      this.event(a.generation, {
        type: "released",
        generation: a.generation,
        activationId: this.down,
      });
      return true;
    }
    if (!this.practice && !hasEditor) return false;
    if (input.isAutoRepeat && input.code === this.localCode && this.down) return true;
    if (!matchesVoiceShortcut(input, p.shortcut)) return false;
    const id = randomUUID();
    this.localCode = input.code;
    this.press(id, sender);
    if (this.down === id && a.broker)
      void a.broker.observe(a.generation, id).catch(() =>
        this.event(a.generation, {
          type: "cancelled",
          generation: a.generation,
          activationId: id,
        }),
      );
    return true;
  }
  private localCode = "";
  private endPractice(passed: boolean) {
    if (passed && this.active) this.active.verified = true;
    this.resetInteraction();
    this.state.shortcutPractice = passed ? "passed" : "failed";
    this.reportActive();
  }
  async interact(
    kind: "shortcut-recording" | "shortcut-practice",
    active: boolean,
    current: () => boolean,
  ) {
    if (typeof active !== "boolean" || this.busy)
      throw new Error("Cannot change shortcut capture right now.");
    this.resetInteraction();
    this.state.shortcutPractice = null;
    if (!active) {
      this.reportActive();
      return;
    }
    if (kind === "shortcut-recording") this.suppressed = true;
    else {
      this.practice = true;
      this.state.shortcutPractice = "waiting";
      if (!this.active) {
        this.busy = true;
        try {
          const p = this.state.preferences;
          const next = await this.prepare(p);
          if (next.broker && p.global) await next.broker.commit(next.generation);
          if (!current() || this.closed || !this.practice)
            throw new Error("Shortcut practice ended.");
          this.active = next;
          this.candidate = undefined;
          this.temporary = true;
        } catch (error) {
          this.resetInteraction();
          this.state.shortcutPractice = "failed";
          this.failed(error, this.state.preferences);
          throw error;
        } finally {
          this.candidate?.close();
          this.candidate = undefined;
          this.busy = false;
        }
      }
    }
    this.timeout = setTimeout(
      () => {
        if (this.practice) this.endPractice(false);
        else this.resetInteraction();
      },
      this.practice ? 15000 : 31000,
    );
    this.publish();
  }
  private resetInteraction() {
    clearTimeout(this.timeout);
    this.suppressed = false;
    this.practice = false;
    if (this.temporary) {
      this.temporary = false;
      this.disarm();
    }
  }
  blur(sender: WebContents) {
    this.gestures.blur(sender);
    if (!this.active?.preferences.global) this.down = undefined;
    if (this.practice) this.endPractice(false);
    else if (this.suppressed) this.resetInteraction();
  }
  navigate() {
    this.contextRevision = 0;
    this.rules = DEFAULT_RESOLVED_KEYBINDINGS;
    this.resetInteraction();
  }
  disarm() {
    const old = this.active;
    this.active = undefined;
    this.down = undefined;
    this.gestures.cancel();
    old?.broker?.close();
    this.state.shortcutActive = false;
  }
  close() {
    this.closed = true;
    this.resetInteraction();
    this.disarm();
    this.candidate?.close();
  }
}
