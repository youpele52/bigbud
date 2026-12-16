import { randomUUID } from "node:crypto";
import { availablePackageMemory } from "./packageMemory";
import type { VoiceState, VoiceModel } from "@bigbud/contracts/voice";
import type { VoiceSettings } from "./preferences";
import type { VoiceRuntimePack } from "./runtimePack";
import { VoiceWorker } from "./worker";
import type { PackageModel } from "./packageModel";

export class VoicePackages {
  private active: VoiceWorker | null = null;
  private stopping: Promise<void> = Promise.resolve();
  private closed = false;
  constructor(
    private root: string,
    private settings: VoiceSettings,
    private state: VoiceState,
    readonly runtime: VoiceRuntimePack,
  ) {}

  get digests() {
    return this.runtime.release?.models ?? [];
  }

  memoryBudget?: number;
  async refresh() {
    const release = this.runtime.release;
    if (!release) return;
    const installed = !!(await this.runtime.verifiedPath());
    this.memoryBudget = await availablePackageMemory();
    if (!this.closed)
      this.state.runtime = { version: release.version, bytes: release.bytes, installed };
  }

  async stop() {
    const worker = this.active;
    if (worker) {
      this.active = null;
      this.stopping = worker.terminate();
    }
    await this.stopping;
  }

  close() {
    this.closed = true;
    void this.stop().catch(() => {});
  }

  private async open(
    model: VoiceModel,
    signal: AbortSignal,
    event: (value: Record<string, unknown>) => void,
    fail: (message: string) => void,
  ) {
    if (!model.sha256 || !this.digests.includes(model.sha256))
      throw new Error("Unapproved voice model");
    await this.stopping;
    const [freeRam, path] = await Promise.all([
      availablePackageMemory(),
      this.runtime.verifiedPath(),
    ]);
    signal.throwIfAborted();
    if (!model.minFreeRam || freeRam < model.minFreeRam)
      throw new Error("Not enough available memory for this voice model.");
    if (!path) {
      if (this.state.runtime) this.state.runtime.installed = false;
      throw new Error("Repair the voice runtime before using this model.");
    }
    if (this.closed || this.active) throw new Error("Voice runtime unavailable");
    const worker = new VoiceWorker(path, this.root, event, fail, "audio", {
      digests: [model.sha256],
      runtime: true,
    });
    this.active = worker;
    return { worker, freeRam };
  }

  async verify(model: PackageModel, signal: AbortSignal) {
    const job = randomUUID();
    const request = { type: "verify-package", job, model: model.id, digest: model.sha256 };
    await this.run(
      model,
      signal,
      request,
      (e) =>
        e.type === "package-verified" &&
        e.job === job &&
        e.model === model.id &&
        e.digest === model.sha256,
    );
  }

  async prepare(
    model: VoiceModel,
    signal: AbortSignal,
    event: (value: Record<string, unknown>) => void,
    fail: (message: string) => void,
  ) {
    const request = {
      type: "scan",
      packageOnly: true,
      roots: this.settings.discoveryRoots(),
      forgotten: this.settings.forgotten,
      language: this.state.preferences.language,
    };
    return this.run(
      model,
      signal,
      request,
      (e) =>
        e.type === "catalog" &&
        e.language === request.language &&
        Array.isArray(e.ranked) &&
        e.ranked.includes(model.id) &&
        Array.isArray(e.models) &&
        e.models.some(
          (row) => row?.id === model.id && row.sha256 === model.sha256 && row.installed === true,
        ),
      { event, fail },
    );
  }

  private async run(
    model: VoiceModel,
    signal: AbortSignal,
    request: object,
    matches: (e: Record<string, unknown>) => boolean,
    session?: { event: (e: Record<string, unknown>) => void; fail: (msg: string) => void },
  ) {
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<void>((done, failed) => {
      resolve = done;
      reject = failed;
    });
    let running = false;
    const fail = (message: string) => {
      if (running) session?.fail(message);
      else reject(new Error(message));
    };
    const { worker, freeRam } = await this.open(
      model,
      signal,
      (e) => {
        if (running) session?.event(e);
        else if (matches(e)) resolve();
        else fail("Voice package verification failed.");
      },
      fail,
    );
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    const timer = setTimeout(() => reject(new Error("Voice package operation timed out.")), 120000);
    try {
      signal.throwIfAborted();
      void worker
        .send({ ...request, freeRam }, () => !signal.aborted && this.active === worker)
        .catch(reject);
      await promise;
      signal.throwIfAborted();
      if (this.closed || this.active !== worker) throw new Error("Voice runtime stopped.");
      running = !!session;
      return worker;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
      if (!running && this.active === worker) await this.stop();
    }
  }
}
