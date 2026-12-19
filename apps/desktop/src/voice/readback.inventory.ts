import type { ReadbackState } from "@bigbud/contracts/voice";
import { speakers } from "./pack.controller";
import { nativeDefault, type TtsWorker } from "./ttsWorker";

// Auto-detect describes microphone input, not a spoken locale. In that case
// use the device locale and let the qualified native resolver choose an ID.
export function readbackLanguage(language: string) {
  return language === "auto" ? Intl.DateTimeFormat().resolvedOptions().locale : language;
}

export class ReadbackInventory {
  private revision = 0;
  private scanning?: Promise<void> | undefined;
  constructor(
    private view: ReadbackState,
    private worker: Pick<TtsWorker, "voices">,
    private publish: () => void,
    private language: () => string,
  ) {}

  get pending() {
    return Boolean(this.scanning);
  }

  invalidate() {
    this.scanning = undefined;
  }

  refresh(barrier: Promise<void>) {
    this.revision++;
    return this.scan(barrier);
  }

  scan(barrier: Promise<void>) {
    if (this.scanning) return this.scanning;
    const scan: Promise<void> = barrier
      .then(async () => {
        if (this.scanning !== scan) return;
        let revision: number;
        let language: string;
        let native: ReadbackState["voices"];
        let resolved: string | null | undefined;
        do {
          revision = this.revision;
          language = this.language();
          resolved = undefined;
          try {
            native = await this.worker.voices(language, (id) => {
              resolved = id;
            });
          } catch (error) {
            if (this.scanning !== scan) return;
            if (revision === this.revision && language === this.language()) throw error;
            native = [];
          }
          if (this.scanning !== scan) return;
        } while (revision !== this.revision || language !== this.language());
        const voices = [...native, ...speakers(this.view)];
        this.view.voices = voices;
        const id = nativeDefault(native, language, resolved);
        if (id) this.view.defaultVoiceId = id;
        else delete this.view.defaultVoiceId;
        this.view.error = voices.length ? null : "No local speech voices are available.";
        if (this.view.voice && !voices.some((v) => v.id === this.view.voice))
          this.view.error = "Selected voice unavailable. Choose an installed voice.";
        else if (!this.view.voice && voices.length && id === null)
          this.view.error = "No matching system voice. Choose an installed voice.";
      })
      .catch(() => {
        if (this.scanning !== scan) return;
        this.view.voices = speakers(this.view);
        delete this.view.defaultVoiceId;
        this.view.error = this.view.voices.some((v) => v.id === this.view.voice)
          ? null
          : "Could not list local voices.";
      })
      .finally(() => {
        if (this.scanning !== scan) return;
        this.scanning = undefined;
        this.publish();
      });
    this.scanning = scan;
    return scan;
  }
}
