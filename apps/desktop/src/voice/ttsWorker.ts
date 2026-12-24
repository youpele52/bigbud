import type { PackLocations } from "./pack.external";
import { VoiceWorker } from "./worker";

export type TtsPhraseInput = {
  id: string;
  text: string;
  offset: number;
  final: boolean;
  voice: string | null;
  language: string;
  rate: number;
  includeInlineCode: boolean;
  includeCode: boolean;
  includePaths: boolean;
  includeUrls: boolean;
};
type PhraseResult = { type: "spoken" | "waiting" | "done"; offset: number };
type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  minOffset: number;
  maxOffset: number;
  text?: string;
};
const requestTimeoutMs = 30_000;
// Native playback allows 120 seconds; inventory deadlines must not cut off slow speech.
const phraseTimeoutMs = 125_000;
const idleTimeoutMs = 60_000;
const maxInputBytes = 65_536;

const base = (value: string) => value.toLowerCase().split(/[-_]/, 1)[0];

// null means there is no safe default; undefined leaves ordering to an older helper.
export function nativeDefault(
  voices: { id: string; language: string }[],
  language: string,
  resolved: string | null | undefined,
) {
  const requested = base(language);
  const matches = voices.filter((v) => base(v.language) === requested);
  if (!matches.length) return null;
  if (resolved === undefined) return matches.length === 1 ? matches[0]?.id : undefined;
  return matches.some((v) => v.id === resolved) ? resolved : null;
}

function validOffset(text: string, offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > Buffer.byteLength(text)) return false;
  if (offset === 0 || offset === Buffer.byteLength(text)) return true;
  const byte = Buffer.from(text)[offset];
  return byte !== undefined && (byte & 0xc0) !== 0x80;
}
function validatePhrase(input: TtsPhraseInput) {
  if (
    typeof input.id !== "string" ||
    !input.id ||
    Buffer.byteLength(input.id) > 256 ||
    typeof input.text !== "string" ||
    Buffer.byteLength(input.text) > maxInputBytes ||
    !validOffset(input.text, input.offset) ||
    typeof input.final !== "boolean" ||
    (input.voice !== null && (typeof input.voice !== "string" || !input.voice)) ||
    typeof input.language !== "string" ||
    !input.language ||
    !Number.isFinite(input.rate) ||
    input.rate <= 0 ||
    typeof input.includeInlineCode !== "boolean" ||
    typeof input.includeCode !== "boolean" ||
    typeof input.includePaths !== "boolean" ||
    typeof input.includeUrls !== "boolean"
  )
    throw new Error("Invalid TTS phrase");
}

export class TtsWorker {
  private readonly worker: VoiceWorker;
  private readonly pending = new Map<string, Pending>();
  private idle: ReturnType<typeof setTimeout> | undefined;
  private stopping: Promise<void> | null = null;
  private generation = 0;
  private closed = false;

  private selection?: { language: string; id: string | null | undefined } | undefined;

  constructor(binary: string, root: string, packRoot?: string, external?: PackLocations) {
    this.worker = new VoiceWorker(
      binary,
      root,
      (event) => this.receive(event),
      (message) => this.rejectPending(message),
      "tts",
      packRoot,
      external,
    );
  }

  // Never run the executable-library probe in an active speech process.
  static async probeRuntime(binary: string, root: string, packRoot: string) {
    const probe = new TtsWorker(binary, root, packRoot);
    try {
      return (await probe.request<boolean>({ type: "runtime-probe" }, "runtime-probe")) === true;
    } catch {
      return false;
    } finally {
      probe.close();
    }
  }

  async voices(language?: string, resolved?: (id: string | null) => void) {
    if (language !== undefined) this.selection = { language, id: null };
    const { voices: result, defaultVoiceId } = await this.request<{
      voices: Array<{ id: string; name: string; language: string }>;
      defaultVoiceId?: unknown;
    }>(language === undefined ? { type: "voices" } : { type: "voices", language }, "voices");
    if (
      !Array.isArray(result) ||
      result.some(
        (voice) =>
          !voice ||
          typeof voice.id !== "string" ||
          !voice.id ||
          voice.id.startsWith("neural:") ||
          typeof voice.name !== "string" ||
          !voice.name ||
          typeof voice.language !== "string" ||
          !voice.language,
      )
    )
      throw new Error("Invalid TTS voices response");
    if (defaultVoiceId !== undefined) {
      if (
        defaultVoiceId !== null &&
        (typeof defaultVoiceId !== "string" || !result.some((v) => v.id === defaultVoiceId))
      )
        throw new Error("Invalid TTS default voice");
      resolved?.(defaultVoiceId);
    }
    if (language !== undefined) {
      this.selection = { language, id: nativeDefault(result, language, defaultVoiceId) };
    }
    return result;
  }

  async phrase(input: TtsPhraseInput): Promise<PhraseResult> {
    validatePhrase(input);
    // Bind automatic playback to the inventory shown for this job. A legacy
    // helper with several candidates still owns its own native ordering.
    if (input.voice === null && this.selection) {
      if (this.selection.language !== input.language || this.selection.id === null)
        throw new Error("No matching system voice");
      if (this.selection.id) input = { ...input, voice: this.selection.id };
    }
    return this.request<PhraseResult>(
      { type: "speak", ...input },
      `phrase:${input.id}`,
      input.offset,
      Buffer.byteLength(input.text),
      input.text,
      phraseTimeoutMs,
    );
  }

  private async request<T>(
    message: object,
    key: string,
    minOffset = 0,
    maxOffset = Number.MAX_SAFE_INTEGER,
    text?: string,
    timeoutMs = requestTimeoutMs,
  ): Promise<T> {
    if (this.closed) throw new Error("TTS worker is closed");
    const generation = this.generation;
    if (this.stopping) await this.stopping;
    if (this.closed) throw new Error("TTS worker is closed");
    if (generation !== this.generation) throw new Error("TTS stopped");
    if (this.pending.has(key)) throw new Error("TTS request already pending");
    clearTimeout(this.idle);
    let resolveRequest!: (value: T) => void;
    let rejectRequest!: (error: Error) => void;
    const result = new Promise<T>((resolve, reject) => {
      resolveRequest = resolve;
      rejectRequest = reject;
    });
    const timer = setTimeout(() => {
      this.rejectPendingFor(key, "TTS request timed out");
      void this.stop().catch(() => {});
    }, timeoutMs);
    this.pending.set(key, {
      resolve: resolveRequest as (value: unknown) => void,
      reject: rejectRequest,
      timer,
      minOffset,
      maxOffset,
      ...(text === undefined ? {} : { text }),
    });
    void this.worker
      .send(message, () => generation === this.generation && !this.closed && !this.stopping)
      .catch((error: unknown) => {
        if (this.pending.get(key)?.timer !== timer) return;
        this.rejectPendingFor(
          key,
          error instanceof Error ? error.message : "TTS worker unavailable",
        );
      });
    return result;
  }

  private receive(event: Record<string, unknown>) {
    if (this.stopping) return;
    if (event.type === "runtime-probe") {
      this.resolvePending("runtime-probe", event.available === true);
      return;
    }
    if (event.type === "voices") {
      this.resolvePending("voices", event);
      return;
    }
    if (event.type === "error" && event.id === undefined) {
      this.rejectPendingFor("runtime-probe", "Voice runtime unavailable");
      this.rejectPendingFor("voices", "TTS inventory unavailable");
      return;
    }
    if (typeof event.id !== "string") return;
    const key = `phrase:${event.id}`;
    const pending = this.pending.get(key);
    if (!pending) return;
    if (event.type === "error") {
      this.rejectPendingFor(
        key,
        typeof event.message === "string" ? event.message : "TTS request failed",
      );
      return;
    }
    if (event.type === "waiting") {
      if (event.offset !== undefined) this.rejectPendingFor(key, "Invalid TTS offset");
      else this.resolvePending(key, { type: "waiting", offset: pending.minOffset });
      return;
    }
    if (event.type !== "spoken" && event.type !== "done") return;
    const offset = Number(event.offset);
    if (
      !Number.isSafeInteger(event.offset) ||
      (event.type === "spoken" && offset <= pending.minOffset) ||
      (event.type === "done" && offset !== pending.maxOffset) ||
      offset > pending.maxOffset ||
      (pending.text !== undefined && !validOffset(pending.text, offset))
    ) {
      this.rejectPendingFor(key, "Invalid TTS offset");
      return;
    }
    this.resolvePending(key, { type: event.type, offset });
  }

  private resolvePending(key: string, value: unknown) {
    const pending = this.pending.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(key);
    pending.resolve(value);
    this.armIdle();
  }

  private rejectPendingFor(key: string, message: string) {
    const pending = this.pending.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(key);
    pending.reject(new Error(message));
    this.armIdle();
  }

  private rejectPending(message: string) {
    for (const [key, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(key);
      pending.reject(new Error(message));
    }
  }

  private armIdle() {
    if (this.pending.size || this.closed || this.stopping) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.stop().catch(() => {}), idleTimeoutMs);
    this.idle.unref();
  }

  async stop(): Promise<void> {
    clearTimeout(this.idle);
    this.generation++;
    this.rejectPending("TTS stopped");
    if (this.stopping) return this.stopping;
    this.stopping = this.worker
      .terminate()
      .catch((error: unknown) => {
        this.closed = true;
        throw error;
      })
      .finally(() => {
        this.stopping = null;
      });
    return this.stopping;
  }

  close(): void {
    this.closed = true;
    void this.stop().catch(() => {});
  }
}
