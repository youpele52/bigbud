import { VoiceWorker } from "./worker";
import { shortcutChord } from "./shortcut";
import type { VoicePreferences } from "@bigbud/contracts/voice";

type Reply = Record<string, unknown>;
export type ShortcutFailure =
  | "conflict"
  | "unsupported"
  | "permission"
  | "unavailable"
  | "reserved"
  | "unverified";
export class RegistrationError extends Error {
  constructor(
    readonly reason: ShortcutFailure,
    message: string,
  ) {
    super(message);
  }
}
const messages: Record<ShortcutFailure, string> = {
  conflict: "The shortcut is already in use.",
  unsupported:
    "This shortcut mode isn't supported here. Try in-app Tap to toggle or use the microphone.",
  permission: "Shortcut permission is required.",
  unavailable: "The shortcut could not be registered.",
  reserved: "This shortcut is reserved by the system.",
  unverified: "Release detection could not be verified. Choose a supported mode.",
};
export function registrationError(reason: unknown) {
  const code =
    typeof reason === "string" && Object.hasOwn(messages, reason)
      ? (reason as ShortcutFailure)
      : "unavailable";
  return new RegistrationError(code, messages[code]);
}
export class ShortcutBroker {
  private readonly worker: VoiceWorker;
  private pending:
    | { generation: number; expected: string; resolve: () => void; reject: (error: Error) => void }
    | undefined;
  constructor(binary: string, root: string, event: (value: Reply) => void, failed: () => void) {
    this.worker = new VoiceWorker(
      binary,
      root,
      (value) => {
        const p = this.pending;
        if (
          p &&
          p.generation === value.generation &&
          (value.type === p.expected || value.type === "rejected")
        ) {
          if (value.type === "rejected") p.reject(registrationError(value.reason));
          else p.resolve();
          return;
        }
        event(value);
      },
      () => {
        this.pending?.reject(registrationError("unavailable"));
        failed();
      },
      "shortcuts",
    );
  }
  private request(generation: number, expected: string, message: object) {
    if (this.pending) throw new Error("Shortcut update in progress.");
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        if (this.pending !== pending) return;
        clearTimeout(timer);
        this.pending = undefined;
        if (error) reject(error);
        else resolve();
      };
      const pending = {
        generation,
        expected,
        resolve: () => finish(),
        reject: (error: Error) => finish(error),
      };
      this.pending = pending;
      const timer = setTimeout(() => {
        if (this.pending === pending) this.close();
      }, 5000);
      void this.worker
        .send({ ...message, generation })
        .catch(() => finish(registrationError("unavailable")));
    });
  }
  bind(p: VoicePreferences, generation: number) {
    return this.request(generation, "bound", {
      type: "bind",
      ...shortcutChord(p.shortcut),
      activation: p.activation ?? "hold",
    });
  }
  armLocal(p: VoicePreferences, generation: number) {
    return this.request(generation, "local-armed", {
      type: "arm-local",
      ...shortcutChord(p.shortcut),
      activation: "hold",
    });
  }
  observe(generation: number, activationId: string) {
    return this.worker.send({ type: "observe", generation, activationId });
  }
  commit(generation: number) {
    return this.request(generation, "committed", { type: "commit" });
  }
  rollback(generation: number) {
    return this.request(generation, "rolled-back", { type: "rollback" });
  }
  close() {
    this.pending?.reject(registrationError("unavailable"));
    this.worker.close();
  }
}
