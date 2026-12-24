import { freemem, totalmem } from "node:os";
import { mkdir, statfs } from "node:fs/promises";
import { download, isArtifact, type Artifact } from "./download";
import { appleSpeech } from "./apple";
import { fitsStorage, voiceStorage } from "./storage";
import type { VoiceState } from "@bigbud/contracts/voice";
import type { VoiceWorker } from "./worker";
import type { VoiceSettings } from "./preferences";

export class VoiceLibrary {
  private artifacts: Artifact[] = [];
  private job: AbortController | null = null;
  private verification: {
    model: string;
    signal: AbortSignal;
    resolve: () => void;
    reject: (reason: Error) => void;
  } | null = null;
  private scanTimer: ReturnType<typeof setTimeout> | undefined;
  private scanGeneration = 0;
  private rescan = false;
  private closed = false;
  constructor(
    private root: string,
    private settings: VoiceSettings,
    private state: VoiceState,
    private worker: VoiceWorker,
    private publish: () => void,
    private appleBinary: string,
  ) {}
  private ranked: string[] = [];
  private measured: string | null = null;
  recommend() {
    const { models, storage, preferences } = this.state;
    const detector = models.find((a) => a.id === "speech-detector");
    const installedApple = models.find((a) => a.id === "apple-speech" && a.installed);
    const candidates = this.ranked.flatMap((id) => models.filter((a) => a.id === id));
    if (installedApple) candidates.push(installedApple);
    const eligible = candidates.filter(
      (a) => a.compatible !== false && detector && storage && fitsStorage([a, detector], storage),
    );
    const selected = eligible.find((a) => a.installed && a.id === preferences.model);
    const measured = eligible.find((a) => a.id === this.measured);
    const local = eligible.find((a) => a.installed);
    const liveMatch =
      preferences.preferLive && !measured
        ? eligible.find((a) => a.live && (!local || a.installed))
        : undefined;
    const first =
      selected ??
      liveMatch ??
      (preferences.preferLive || measured?.installed ? measured : local) ??
      local ??
      measured ??
      eligible[0];
    this.state.measuredRecommendation = measured?.id ?? null;
    this.state.recommended = first?.id ?? null;
  }
  private storageRevision = 0;
  private refreshStorage() {
    const revision = ++this.storageRevision;
    void voiceStorage(this.root, this.settings, this.state.models)
      .then((storage) => {
        if (!this.closed && revision === this.storageRevision) {
          this.state.storage = storage;
          this.recommend();
          this.publish();
        }
      })
      .catch(() => undefined);
  }
  private appleCheck: AbortController | null = null;
  private refreshApple() {
    this.appleCheck?.abort();
    const check = new AbortController();
    this.appleCheck = check;
    const language = this.state.preferences.language;
    void appleSpeech(this.appleBinary, language, false, check.signal)
      .then((model) => {
        if (!model || check.signal.aborted || language !== this.state.preferences.language) return;
        this.state.models = [...this.state.models.filter((a) => a.id !== "apple-speech"), model];
        this.recommend();
        this.publish();
      })
      .catch(() => undefined);
  }
  private suspended = false;
  suspend(value: boolean) {
    this.suspended = value;
    if (value) this.worker.unload();
  }
  preload() {
    const { preferences: p, status, models, scanning, settingsReadOnly } = this.state;
    if (
      this.closed ||
      this.suspended ||
      settingsReadOnly ||
      scanning ||
      status !== "idle" ||
      !p.preloadModel ||
      !p.enabled ||
      p.paused ||
      p.dictationEnabled === false ||
      !p.model ||
      p.model === "apple-speech" ||
      p.model === "speech-detector"
    )
      return;
    const selected = models.find((m) => m.id === p.model && m.installed && m.compatible !== false);
    if (selected && models.some((m) => m.id === "speech-detector" && m.installed)) {
      this.worker.preload(selected.id, selected.bytes);
    }
  }
  async scan() {
    if (this.closed) return;
    if (this.state.scanning) {
      this.rescan = true;
      return;
    }
    this.state.scanning = true;
    this.state.error = null;
    this.publish();
    const generation = ++this.scanGeneration;
    this.scanTimer = setTimeout(() => {
      if (generation === this.scanGeneration) this.fail("Voice discovery timed out.");
    }, 120_000);
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const disk = await statfs(this.root).catch(() => null);
      if (!this.state.scanning || generation !== this.scanGeneration) return;
      await this.worker.send({
        type: "scan",
        selected: this.state.preferences.model,
        preferLive: this.state.preferences.preferLive ?? false,
        totalRam: totalmem(),
        freeRam: freemem(),
        freeDisk: disk ? disk.bavail * disk.bsize : 0,
        roots: this.settings.discoveryRoots(),
        forgotten: this.settings.forgotten,
        language: this.state.preferences.language,
      });
    } catch (error) {
      if (generation === this.scanGeneration) this.fail("Voice service is unavailable.");
      throw error;
    }
  }
  catalog(models: unknown, ranked: unknown, measured: unknown, language: unknown) {
    if (this.closed) return;
    if (typeof language !== "string") throw new Error("Missing catalog language");
    if (language !== this.state.preferences.language) {
      clearTimeout(this.scanTimer);
      this.state.scanning = false;
      this.rescan = false;
      void this.scan().catch(() => undefined);
      return;
    }
    if (
      !Array.isArray(models) ||
      !models.every(isArtifact) ||
      !Array.isArray(ranked) ||
      ranked.length > models.length ||
      !ranked.every((id) => typeof id === "string" && models.some((model) => model.id === id))
    )
      throw new Error("Invalid model catalog");
    clearTimeout(this.scanTimer);
    this.state.scanning = false;
    this.artifacts = models;
    this.state.models = models.map(
      ({ id, name, bytes, languages, live, installed, external, license, repository, sha256 }) => ({
        id,
        sha256,
        name,
        bytes,
        languages,
        live,
        compatible: id === "speech-detector" || ranked.includes(id),
        installed,
        external,
        license,
        repository: `https://huggingface.co/${repository}`,
      }),
    );
    this.measured = typeof measured === "string" && ranked.includes(measured) ? measured : null;
    this.ranked = ranked;
    this.recommend();
    this.refreshStorage();
    this.refreshApple();
    this.publish();
    if (this.rescan) {
      this.rescan = false;
      void this.scan().catch(() => undefined);
    } else this.preload();
  }
  verified(id: unknown) {
    const verification = this.verification;
    if (!this.closed && verification && verification.model === id) verification.resolve();
  }
  fail(message: string) {
    if (this.closed) return;
    clearTimeout(this.scanTimer);
    this.rescan = false;
    this.state.scanning = false;
    if (this.verification) {
      this.verification.reject(new Error(message));
      this.verification = null;
      this.worker.close();
    }
    this.state.error = message;
    this.publish();
  }
  cancel() {
    this.job?.abort();
    if (this.verification) {
      this.verification.reject(new Error("Download cancelled"));
      this.verification = null;
      this.worker.close();
      ++this.scanGeneration;
      clearTimeout(this.scanTimer);
      this.state.scanning = false;
      this.rescan = false;
    }
  }
  close() {
    this.closed = true;
    ++this.scanGeneration;
    this.state.scanning = false;
    this.state.download = null;
    this.storageRevision++;
    clearTimeout(this.scanTimer);
    this.appleCheck?.abort();
    this.cancel();
  }
  private async installOne(model: Artifact, signal: AbortSignal) {
    const progress = (received: number) => {
      if (this.closed || signal.aborted || this.job?.signal !== signal) return;
      this.state.download = {
        model: model.id,
        received,
        total: model.bytes,
        stage: received === model.bytes ? "verifying" : "downloading",
      };
      this.publish();
    };
    progress(0);
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled || this.closed || signal.aborted || this.job?.signal !== signal) return;
      const error = new Error("Voice download timed out.");
      error.name = "TimeoutError";
      this.job.abort(error);
      if (this.verification?.signal === signal) {
        this.verification.reject(error);
        this.verification = null;
        this.worker.close();
      }
    }, 30 * 60_000);
    try {
      await download(this.root, model, signal, progress);
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        this.verification = { model: model.id, signal, resolve, reject };
        void this.worker.send({ type: "verify", model: model.id }).catch(reject);
      });
    } finally {
      settled = true;
      if (this.verification?.signal === signal) this.verification = null;
      clearTimeout(timeout);
    }
  }
  async install(id: string) {
    if (this.closed) throw new Error("Voice library is closed.");
    if (this.state.status !== "idle")
      throw new Error("Finish dictation before changing the voice library.");
    if (this.job) throw new Error("Another model download is running.");
    const apple = id === "apple-speech" && this.state.models.some((a) => a.id === id);
    const model = this.artifacts.find((a) => a.id === (apple ? "speech-detector" : id));
    const detector = this.artifacts.find((a) => a.id === "speech-detector");
    if (!model || !detector) throw new Error("Rescan the voice library before downloading.");
    const job = new AbortController();
    this.job = job;
    this.state.error = null;
    this.state.download = {
      model: id,
      received: 0,
      total: apple ? 0 : model.bytes,
      stage: "downloading",
    };
    this.publish();
    try {
      const artifacts = [...new Set([detector, model])];
      const storage = await voiceStorage(this.root, this.settings, artifacts);
      job.signal.throwIfAborted();
      if (!fitsStorage(artifacts, storage))
        throw new Error("Insufficient space for voice downloads");
      for (const a of artifacts) {
        job.signal.throwIfAborted();
        if (!a.installed) await this.installOne(a, job.signal);
      }
      if (apple) {
        this.state.download = { model: id, received: 0, total: 0, stage: "downloading" };
        this.publish();
        const result = await appleSpeech(
          this.appleBinary,
          this.state.preferences.language,
          true,
          job.signal,
        );
        if (!result?.installed) throw new Error("Apple Speech is unavailable for this language.");
      }
      await this.scan();
    } catch (error) {
      if (!job.signal.aborted || job.signal.reason?.name !== "AbortError") {
        const message =
          job.signal.reason?.name === "TimeoutError"
            ? String(job.signal.reason.message)
            : "Model download or verification failed. Check connectivity and free space, then retry.";
        this.state.error = message;
        throw new Error(message, { cause: error });
      }
    } finally {
      if (this.job === job) this.job = null;
      if (!this.closed) {
        this.refreshStorage();
        this.state.download = null;
        this.publish();
        if (job.signal.reason?.name === "AbortError" && !this.state.scanning)
          await this.scan().catch(() => undefined);
      }
    }
  }
}
