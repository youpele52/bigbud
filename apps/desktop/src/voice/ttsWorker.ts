import { VoiceWorker } from "./worker";

export type TtsPhraseInput = {
  id: string;
  text: string;
  offset: number;
  final: boolean;
  voice: string | null;
  language: string;
  rate: number;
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
const idleTimeoutMs = 60_000;
const maxInputBytes = 65_536;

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

  constructor(binary: string, root: string) {
    this.worker = new VoiceWorker(
      binary,
      root,
      (event) => this.receive(event),
      (message) => this.rejectPending(message),
      "tts",
    );
  }

  async voices(): Promise<Array<{ id: string; name: string; language: string }>> {
    const result = await this.request<Array<{ id: string; name: string; language: string }>>(
      { type: "voices" },
      "voices",
    );
    if (
      !Array.isArray(result) ||
      result.some(
        (voice) =>
          !voice ||
          typeof voice.id !== "string" ||
          !voice.id ||
          typeof voice.name !== "string" ||
          !voice.name ||
          typeof voice.language !== "string" ||
          !voice.language,
      )
    )
      throw new Error("Invalid TTS voices response");
    return result;
  }

  async phrase(input: TtsPhraseInput): Promise<PhraseResult> {
    validatePhrase(input);
    return this.request<PhraseResult>(
      { type: "speak", ...input },
      `phrase:${input.id}`,
      input.offset,
      Buffer.byteLength(input.text),
      input.text,
    );
  }

  private async request<T>(
    message: object,
    key: string,
    minOffset = 0,
    maxOffset = Number.MAX_SAFE_INTEGER,
    text?: string,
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
    }, requestTimeoutMs);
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
        this.rejectPendingFor(
          key,
          error instanceof Error ? error.message : "TTS worker unavailable",
        );
      });
    return result;
  }

  private receive(event: Record<string, unknown>) {
    if (this.stopping) return;
    if (event.type === "voices") {
      this.resolvePending("voices", event.voices);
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
