import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import type { ReadbackCommand, ReadbackState, VoiceState } from "@bigbud/contracts/voice";
import { requestVoiceSummary } from "../backend/voiceSummary";
import type { VoiceSettings } from "./preferences";
import { parseReadbackPreferences } from "./preferences.readback";
import type { TtsWorker } from "./ttsWorker";
import {
  checkReadbackIdentity,
  checkReadbackUpdate,
  readbackTurnKey,
  type ReadbackUpdate,
} from "./readback.input";

type Update = ReadbackUpdate;
type Turn = {
  owner: WebContents;
  valid: () => boolean;
  job: string;
  mode: "full" | "summary";
};
type Job = {
  owner: WebContents;
  valid: () => boolean;
  key: string;
  turnKey: string;
  mode: "full" | "summary";
  input: Update;
  offset: number;
  running: boolean;
  rerun: boolean;
  summary: boolean;
  abort: AbortController;
  boundary?: { promise: Promise<void>; resolve: () => void } | undefined;
};

export function isReadbackCommand(cmd: { type: string }): cmd is ReadbackCommand {
  return (
    typeof cmd.type === "string" && (cmd.type === "readback" || cmd.type.startsWith("readback-"))
  );
}

export class VoiceReadback {
  private readonly view: ReadbackState;
  private active?: Job | undefined;
  private readonly retired = new Set<string>();
  private readonly turns = new Map<string, Turn>();
  private readonly fencedJobs = new Set<string>();
  private suspended = false;
  private scanning?: Promise<void> | undefined;
  private barrier = Promise.resolve();
  constructor(
    private state: VoiceState,
    private settings: VoiceSettings,
    private worker: Pick<TtsWorker, "phrase" | "stop" | "voices" | "close">,
    private publish: () => void,
    private summarize = requestVoiceSummary,
  ) {
    this.view = { ...settings.readback, voices: [], status: "idle" };
    state.readback = this.view;
  }
  private ready() {
    const p = this.state.preferences;
    return (
      !this.suspended &&
      !this.state.settingsReadOnly &&
      p.enabled &&
      !p.paused &&
      this.view.enabled &&
      this.view.acknowledged &&
      this.state.status === "idle"
    );
  }
  private fenceKey(owner: WebContents, job: string) {
    return `${owner.id}:${job}`;
  }
  private fence(owner: WebContents, job: string) {
    const key = this.fenceKey(owner, job);
    this.fencedJobs.delete(key);
    this.fencedJobs.add(key);
    if (this.fencedJobs.size > 256) this.fencedJobs.delete(this.fencedJobs.values().next().value!);
  }
  private current(job: Job) {
    return (
      this.active === job &&
      this.ready() &&
      job.valid() &&
      !job.owner.isDestroyed() &&
      job.owner.isFocused()
    );
  }
  private retire() {
    const job = this.active;
    if (!job) return;
    this.active = undefined;
    job.abort.abort();
    job.boundary?.resolve();
    job.boundary = undefined;
    this.turns.delete(job.turnKey);
    this.retired.add(job.key);
    if (this.retired.size > 256) this.retired.delete(this.retired.values().next().value!);
    this.view.status = "idle";
    delete this.view.job;
    this.publish();
  }
  private silence() {
    this.barrier = this.worker.stop();
    void this.barrier.catch(() => {
      this.view.error = "Could not confirm playback stopped.";
      this.publish();
    });
    return this.barrier;
  }
  stop(owner?: WebContents) {
    for (const [key, turn] of this.turns) {
      if (!owner || turn.owner === owner) this.turns.delete(key);
    }
    if (this.active && (!owner || owner === this.active.owner)) {
      this.retire();
      return this.silence();
    }
    return this.barrier;
  }
  suspend(value: boolean) {
    this.suspended = value;
    if (value) void this.stop();
  }
  close() {
    this.suspended = true;
    this.turns.clear();
    this.fencedJobs.clear();
    this.retire();
    this.worker.close();
  }
  sync() {
    Object.assign(this.view, this.settings.readback);
    if (!this.ready()) void this.stop();
  }
  private scan() {
    if (this.scanning) return this.scanning;
    this.scanning = this.barrier
      .then(() => this.worker.voices())
      .then((voices) => {
        this.view.voices = voices;
        this.view.error = voices.length ? null : "No local speech voices are available.";
      })
      .catch(() => {
        this.view.error = "Could not list local voices.";
      })
      .finally(() => {
        this.scanning = undefined;
        this.publish();
      });
    return this.scanning;
  }
  async command(owner: WebContents, cmd: ReadbackCommand, valid: () => boolean, main: boolean) {
    const job = this.active;
    if (cmd.type === "readback-stop") {
      this.fence(owner, cmd.job);
      for (const [key, turn] of this.turns) {
        if (turn.owner === owner && turn.job === cmd.job) this.turns.delete(key);
      }
      if (job?.owner === owner && job.input.job === cmd.job) await this.stop(owner);
      return;
    }
    if (!valid() || !owner.isFocused() || this.suspended || this.state.settingsReadOnly)
      throw new Error("Focus this chat to use readback.");
    if (cmd.type === "readback-configure" && main) {
      const patch = parseReadbackPreferences(cmd.preferences);
      const previous = this.settings.readback;
      const next = { ...previous, ...patch };
      const playbackSettingsChanged = Object.keys(next).some(
        (key) =>
          key !== "mode" &&
          next[key as keyof typeof next] !== previous[key as keyof typeof previous],
      );
      this.settings.save(this.state.preferences, undefined, undefined, next);
      Object.assign(this.view, next, { error: null });
      const stopped = playbackSettingsChanged ? this.stop() : this.barrier;
      this.publish();
      await stopped;
      return;
    }
    if (cmd.type === "readback-scan" && main) {
      if (!job) await this.scan();
      return;
    }
    if (!this.ready()) return;
    if (cmd.type === "readback-begin") {
      checkReadbackIdentity(cmd);
      const key = readbackTurnKey(cmd);
      const existing = this.turns.get(key);
      if (this.fencedJobs.has(this.fenceKey(owner, cmd.job))) return;
      if (existing) return;
      this.turns.set(key, { owner, valid, job: cmd.job, mode: this.view.mode });
      if (this.turns.size > 256) this.turns.delete(this.turns.keys().next().value!);
      return;
    }
    if (cmd.type === "readback") return this.update(owner, cmd, valid);
    if (cmd.type === "readback-preview" && main) {
      const id = randomUUID();
      this.update(
        owner,
        {
          type: "readback",
          job: id,
          threadId: id,
          turnId: id,
          sessionEpoch: 0,
          revision: 1,
          final: true,
          text: "This is how bigbud will read your chat replies.",
        },
        valid,
        true,
      );
      return;
    }
    if (!job || job.owner !== owner || !("job" in cmd) || job.input.job !== cmd.job) return;
    if (cmd.type === "readback-pause" && this.view.status === "speaking") {
      this.view.status = "paused";
      this.publish();
      await job.boundary?.promise;
    } else if (cmd.type === "readback-resume" && this.view.status === "paused") {
      await this.barrier;
      if (!this.current(job)) return;
      this.view.status = "speaking";
      this.publish();
      this.pump(job);
    }
  }
  private update(owner: WebContents, input: Update, valid: () => boolean, preview = false) {
    checkReadbackUpdate(input);
    if (this.fencedJobs.has(this.fenceKey(owner, input.job))) return;
    const key = input.replay ? input.job : readbackTurnKey(input);
    const registered = preview ? undefined : this.turns.get(key);
    if (
      registered &&
      (registered.owner !== owner ||
        registered.job !== input.job ||
        !registered.valid() ||
        owner.isDestroyed() ||
        !owner.isFocused())
    ) {
      this.turns.delete(key);
      return;
    }
    const previous = this.active;
    const mode =
      registered?.mode ??
      (previous?.key === key && previous.owner === owner && previous.input.job === input.job
        ? previous.mode
        : this.view.mode);
    if (!preview && input.mode !== undefined && input.mode !== mode) return;
    const summary = !preview && mode === "summary";
    if (summary && (!input.final || input.replay)) return;
    if (this.retired.has(key)) return;
    if (previous?.key === key) {
      if (
        previous.owner !== owner ||
        previous.input.job !== input.job ||
        previous.input.final ||
        input.revision <= previous.input.revision
      )
        return;
      if (!input.text.startsWith(previous.input.text)) {
        const prefix = Buffer.from(previous.input.text).subarray(0, previous.offset);
        if (
          !Buffer.from(input.text).subarray(0, previous.offset).equals(prefix) ||
          previous.running
        ) {
          void this.stop();
          return;
        }
      }
      if (previous.mode !== mode) return;
      previous.input = input;
      this.pump(previous);
      return;
    }
    if (previous) {
      this.retire();
      void this.silence();
    }
    const job: Job = {
      key,
      turnKey: readbackTurnKey(input),
      mode,
      owner,
      valid,
      input,
      offset: 0,
      running: false,
      rerun: false,
      summary,
      abort: new AbortController(),
    };
    this.active = job;
    Object.assign(this.view, {
      job: input.job,
      threadId: input.threadId,
      turnId: input.turnId,
      status: summary ? "summarizing" : "speaking",
      error: null,
    });
    this.publish();
    this.pump(job);
  }
  private pump(job: Job) {
    if (job.running) {
      job.rerun = true;
      return;
    }
    if (this.view.status === "paused") return;
    job.running = true;
    void this.play(job)
      .catch(() => {
        if (this.active !== job || this.view.status === "paused") return;
        this.view.error = job.summary
          ? "Summary unavailable. Choose a verified local text generation model."
          : "Readback unavailable. Check your local voice and audio output.";
        void this.stop();
      })
      .finally(() => {
        job.running = false;
        if (this.active === job && !this.current(job)) void this.stop();
        else if (this.active === job && job.rerun && this.current(job)) {
          job.rerun = false;
          this.pump(job);
        }
      });
  }
  private async play(job: Job) {
    await this.barrier;
    if (!this.current(job)) return;
    if (!this.view.voices.length) await this.scan();
    else if (this.scanning) await this.scanning;
    if (!this.current(job)) return;
    const { voice, rate, includeCode, includeUrls, includePaths } = this.view;
    if (!this.view.voices.length || (voice && !this.view.voices.some((v) => v.id === voice)))
      throw new Error("Voice unavailable");
    if (job.summary) {
      if (!job.input.text.trim() || Buffer.byteLength(job.input.text) > 32768)
        throw new Error("Summary unavailable");
      const text = await this.summarize(job.input.text, job.abort.signal);
      if (!this.current(job)) return;
      job.input = { ...job.input, text };
      job.summary = false;
      this.view.status = "speaking";
      this.publish();
    }
    while (this.current(job) && this.view.status === "speaking") {
      job.rerun = false;
      const input = job.input;
      if (job.offset === Buffer.byteLength(input.text)) {
        if (input.final) this.retire();
        return;
      }
      let resolveBoundary!: () => void;
      const boundary = {
        promise: new Promise<void>((resolve) => {
          resolveBoundary = resolve;
        }),
        resolve: () => resolveBoundary(),
      };
      job.boundary = boundary;
      let response: Awaited<ReturnType<typeof this.worker.phrase>>;
      try {
        response = await this.worker.phrase({
          id: randomUUID(),
          text: input.text,
          offset: job.offset,
          final: input.final,
          voice,
          rate,
          includeCode,
          includeUrls,
          includePaths,
          language: this.state.preferences.language,
        });
        if (response.type === "spoken") job.offset = response.offset;
      } finally {
        if (job.boundary === boundary) job.boundary = undefined;
        boundary.resolve();
      }
      if (!this.current(job)) return;
      if (response.type === "waiting") {
        if (input !== job.input) continue;
        if (input.final) this.retire();
        return;
      }
      if (response.type === "done") return this.retire();
    }
  }
}
