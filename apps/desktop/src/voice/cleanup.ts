import { dialog } from "electron";
import type { VoiceState } from "@bigbud/contracts/voice";
import { getCleanupDestination, requestCleanup } from "./cleanupTransport";
import type { VoiceWorker } from "./worker";

const CLEANUP_WAIT_MS = 8_000;

type Destination = { label: string; fingerprint: string };
type Span = { id: number; start: number; end: number };
type Pending = {
  id: string;
  raw: string;
  local: string;
  controller: AbortController;
  finish: (text: string) => void;
  timer: ReturnType<typeof setTimeout>;
  external: boolean;
  fingerprint: string;
  valid: () => boolean;
};
function isSpan(value: unknown, index: number): value is Span {
  if (!value || typeof value !== "object") return false;
  const s = value as Span;
  return (
    s.id === index &&
    Number.isInteger(s.start) &&
    Number.isInteger(s.end) &&
    s.start >= 0 &&
    s.end > s.start
  );
}
export class VoiceCleanup {
  private destination: Destination | null = null;
  private pending: Pending | null = null;
  private revision = 0;
  constructor(
    private state: VoiceState,
    private worker: VoiceWorker,
    private publish: () => void,
  ) {}
  async refresh() {
    const revision = ++this.revision;
    const current = await getCleanupDestination().catch(() => null);
    if (this.revision !== revision) return;
    if (!current || current.fingerprint !== this.destination?.fingerprint) {
      this.state.cleanupAllowed = false;
      this.state.externalCleanupAllowed = false;
      if (this.pending) this.resolve(this.pending.local);
    }
    this.destination = current;
    this.state.cleanupDestination = current?.label ?? null;
    this.publish();
  }
  async consent(scope: "chat" | "external", enabled: boolean) {
    if (!["chat", "external"].includes(scope) || typeof enabled !== "boolean")
      throw new Error("Invalid cleanup scope");
    if (!enabled) {
      this.revision++;
      if (scope === "chat") this.state.cleanupAllowed = false;
      this.state.externalCleanupAllowed = false;
      if (this.pending && (scope === "chat" || this.pending.external))
        this.resolve(this.pending.local);
      this.publish();
      return;
    }
    const destination = this.destination;
    if (
      !destination ||
      this.state.preferences.cleanup !== "local" ||
      (scope === "external" && !this.state.cleanupAllowed)
    )
      throw new Error("Check the text generation model first.");
    const revision = ++this.revision;
    const { response } = await dialog.showMessageBox({
      type: "question",
      buttons: ["Cancel", "Allow for this session"],
      defaultId: 0,
      cancelId: 0,
      message:
        scope === "external"
          ? "Allow text cleanup in other apps?"
          : "Allow text cleanup in bigbud?",
      detail: `Final English dictation with suspected repetitions will be sent to ${destination.label}. Text may leave this device, be retained by the provider and use your quota. Audio stays local. Turning this off cannot recall text already sent.`,
    });
    if (response !== 1 || revision !== this.revision) return;
    const current = await getCleanupDestination();
    if (revision !== this.revision || this.state.preferences.cleanup !== "local") return;
    if (!current || current.fingerprint !== destination.fingerprint) {
      await this.refresh();
      throw new Error("The cleanup destination changed. Review it again.");
    }
    if (scope === "external") this.state.externalCleanupAllowed = true;
    else this.state.cleanupAllowed = true;
    this.publish();
  }
  grant(external: boolean) {
    return this.state.preferences.cleanup === "local" &&
      this.state.cleanupAllowed &&
      (!external || this.state.externalCleanupAllowed)
      ? this.destination?.fingerprint
      : null;
  }
  begin(input: {
    id: string;
    text: string;
    raw: unknown;
    candidates: unknown;
    external: boolean;
    fingerprint: string;
    valid: () => boolean;
    finish: (text: string) => void;
  }) {
    const { id, text, candidates, raw, external, fingerprint, valid, finish } = input;
    if (
      this.pending ||
      !valid() ||
      fingerprint !== this.grant(external) ||
      !Array.isArray(candidates) ||
      !candidates.length ||
      candidates.length > 32 ||
      !candidates.every(isSpan) ||
      typeof raw !== "string" ||
      Buffer.byteLength(text) > 8192 ||
      candidates.some((c) => c.end > Buffer.byteLength(text))
    )
      return false;
    const controller = new AbortController();
    // Model cleanup runs a provider CLI; past 8 s the locally cleaned text is used.
    const timer = setTimeout(() => this.resolve(text, true), CLEANUP_WAIT_MS);
    const pending: Pending = {
      id,
      raw,
      local: text,
      external,
      controller,
      timer,
      finish,
      fingerprint,
      valid,
    };
    this.pending = pending;
    this.state.cleaning = true;
    this.state.status = "finalizing";
    this.publish();
    const eligible = () =>
      this.pending === pending && valid() && this.grant(external) === fingerprint;
    void (async () => {
      const current = await getCleanupDestination();
      if (!eligible() || current?.fingerprint !== fingerprint) {
        if (this.pending === pending) {
          this.resolve(text, true);
          void this.refresh();
        }
        return;
      }
      const ids = await requestCleanup({ text, candidates, fingerprint }, controller.signal);
      if (!eligible() || !ids.length) {
        if (this.pending === pending) this.resolve(text);
        return;
      }
      await this.worker.send({ type: "apply-cleanup", id, text, ids });
    })().catch(() => {
      if (this.pending === pending) this.resolve(text, true);
    });
    return true;
  }
  private resolve(text: string, failed = false) {
    const pending = this.pending;
    if (!pending) return;
    this.cancel();
    if (failed) this.state.error = "Model cleanup unavailable. Used local text.";
    pending.finish(text);
  }
  original() {
    if (this.pending) this.resolve(this.pending.raw);
  }
  cleaned(id: string, text: string) {
    const pending = this.pending;
    if (pending?.id !== id) return;
    if (!pending.valid() || this.grant(pending.external) !== pending.fingerprint) {
      this.resolve(pending.local, true);
      return;
    }
    this.resolve(text);
  }
  cancel() {
    const pending = this.pending;
    this.pending = null;
    this.state.cleaning = false;
    if (pending) {
      clearTimeout(pending.timer);
      pending.controller.abort();
    }
  }
}
