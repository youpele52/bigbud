import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import type { ReadbackCommand, ReadbackState, VoiceState } from "@bigbud/contracts/voice";
import { applyRevision } from "./readback.window";
import {
  createJob,
  showPlayback,
  playbackStateFor,
  fenceKey,
  remember,
  type Turn,
  phraseBoundary,
  resetClause,
  retryClause,
  type Job,
} from "./readback.job";
import { readbackLanguage, ReadbackInventory } from "./readback.inventory";
import { beginVoiceSummary, localSummaryOwner, requestVoiceSummary } from "../backend/voiceSummary";
import type { VoiceSettings } from "./preferences";
import { parseReadbackPreferences } from "./preferences.readback";
import type { TtsWorker } from "./ttsWorker";
import {
  checkReadbackIdentity,
  checkReadbackUpdate,
  playbackSettingsChanged,
  previewInput,
  readbackTurnKey,
  type ReadbackUpdate,
} from "./readback.input";

export class VoiceReadback {
  private readonly view: ReadbackState;
  private active?: Job | undefined;
  private readonly retired = new Set<string>();
  private turn?: Turn | undefined;
  private readonly fencedJobs = new Set<string>();
  private readonly holds = new Set<"sleep" | "lock" | "closed">();
  private readonly inventory: ReadbackInventory;
  private language: string;
  private barrier = Promise.resolve();
  constructor(
    private state: VoiceState,
    private settings: VoiceSettings,
    private worker: Pick<TtsWorker, "phrase" | "stop" | "voices" | "close">,
    private publish: () => void,
    private summarize = requestVoiceSummary,
    private beginSummary = beginVoiceSummary,
  ) {
    this.language = state.preferences.language;
    this.view = { ...settings.readback, voices: [], status: "idle" };
    state.readback = this.view;
    this.inventory = new ReadbackInventory(this.view, worker, publish, () =>
      readbackLanguage(state.preferences.language),
    );
  }
  stateFor(owner: WebContents) {
    return playbackStateFor(this.state, this.active, owner);
  }
  private ready() {
    const p = this.state.preferences;
    return (
      !this.holds.size &&
      !this.state.settingsReadOnly &&
      p.enabled &&
      !p.paused &&
      this.view.enabled &&
      this.view.acknowledged &&
      this.state.status === "idle"
    );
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
    resetClause(job);
    remember(this.fencedJobs, fenceKey(job.owner, job.input.job));
    job.abort.abort();
    job.boundary?.resolve();
    job.boundary = undefined;
    this.unregister();
    remember(this.retired, job.key);
    this.view.status = "idle";
    delete this.view.job;
    delete this.view.spokenBytes;
    this.publish();
  }
  private silence() {
    this.inventory.invalidate();
    this.barrier = this.worker.stop();
    void this.barrier.catch(() => {
      this.view.error = "Could not confirm playback stopped.";
      this.publish();
    });
    return this.barrier;
  }
  async releaseIdle() {
    if (this.active) throw new Error("Playback in progress.");
    await this.silence();
  }
  private unregister() {
    const turn = this.turn;
    if (!turn) return;
    this.turn = undefined;
    remember(this.fencedJobs, fenceKey(turn.owner, turn.job));
    remember(this.retired, turn.key);
    turn.abort.abort();
  }
  stop(owner?: WebContents) {
    if (!owner || this.turn?.owner === owner) this.unregister();
    if (this.active && (!owner || owner === this.active.owner)) {
      this.retire();
      return this.silence();
    }
    return this.barrier;
  }
  suspend(value: boolean, reason: "sleep" | "lock" = "sleep") {
    const held = this.holds.size > 0;
    if (value) this.holds.add(reason);
    else this.holds.delete(reason);
    if (held === this.holds.size > 0) return;
    if (value) {
      const active = this.active;
      void this.stop();
      if (!active && this.inventory.pending) void this.silence();
    } else if (this.ready()) void this.inventory.scan(this.barrier);
  }
  close() {
    this.holds.add("closed");
    this.unregister();
    this.fencedJobs.clear();
    this.retire();
    this.inventory.invalidate();
    this.worker.close();
  }
  async refreshVoices() {
    if (this.ready() && !this.active) await this.inventory.refresh(this.barrier);
  }
  sync() {
    Object.assign(this.view, this.settings.readback);
    if (!this.ready()) void this.stop();
    else if (this.language !== this.state.preferences.language) {
      void this.stop();
      this.language = this.state.preferences.language;
      void this.refreshVoices();
    }
  }
  async command(owner: WebContents, cmd: ReadbackCommand, valid: () => boolean, main: boolean) {
    const job = this.active;
    if (cmd.type === "readback-stop") {
      remember(this.fencedJobs, fenceKey(owner, cmd.job));
      if (this.turn?.owner === owner && this.turn.job === cmd.job) this.unregister();
      if (job?.owner === owner && job.input.job === cmd.job) await this.stop(owner);
      return;
    }
    if (!valid() || !owner.isFocused() || this.holds.size || this.state.settingsReadOnly)
      throw new Error("Focus this chat to use readback.");
    if ((cmd.type === "readback-configure" && main) || cmd.type === "readback-rate") {
      if (cmd.type === "readback-rate") {
        if (!job || job.owner !== owner || job.input.job !== cmd.job) return;
        if (job.summary || !this.current(job)) return;
      }
      const patch = parseReadbackPreferences(
        cmd.type === "readback-rate" ? { rate: cmd.rate } : cmd.preferences,
      );
      const previous = this.settings.readback;
      const next = { ...previous, ...patch };
      this.settings.save(this.state.preferences, undefined, undefined, next);
      Object.assign(this.view, next, { error: null });
      const stopped = playbackSettingsChanged(previous, next) ? this.stop() : this.barrier;
      this.publish();
      await stopped;
      return;
    }
    if (cmd.type === "readback-scan" && main) {
      if (!job) await this.inventory.scan(this.barrier);
      return;
    }
    if (!this.ready()) return;
    if (cmd.type === "readback-begin") {
      checkReadbackIdentity(cmd);
      const key = readbackTurnKey(cmd);
      if (this.fencedJobs.has(fenceKey(owner, cmd.job))) return;
      if (this.turn?.key === key || this.retired.has(key)) return;
      if (this.turn?.owner === owner && this.turn.job === cmd.job) return;
      void this.stop();
      const mode = this.view.mode;
      const abort = new AbortController();
      const local = () => cmd.backendId === "local" && localSummaryOwner(owner);
      if (mode === "summary" && !local()) {
        remember(this.retired, key);
        this.view.error = "Summary unavailable. A verified local backend is required.";
        this.publish();
        return;
      }
      this.turn = {
        key,
        owner,
        job: cmd.job,
        mode,
        abort,
        valid: () => valid() && (mode !== "summary" || local()),
        lease: mode === "summary" ? this.beginSummary(key, cmd.job, abort.signal) : undefined,
      };
      return;
    }
    if (cmd.type === "readback") return this.update(owner, cmd, valid);
    if (cmd.type === "readback-preview" && main) {
      this.update(owner, previewInput(randomUUID()), valid, true);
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
  private update(owner: WebContents, input: ReadbackUpdate, valid: () => boolean, preview = false) {
    checkReadbackUpdate(input);
    if (this.fencedJobs.has(fenceKey(owner, input.job))) return;
    const key = input.replay ? JSON.stringify(["replay", input.job]) : readbackTurnKey(input);
    const registered = preview || input.replay ? undefined : this.turn;
    if (!preview && !input.replay) {
      if (
        !registered ||
        registered.key !== key ||
        registered.owner !== owner ||
        registered.job !== input.job
      )
        return;
      if (!registered.valid() || owner.isDestroyed()) {
        void this.stop(owner);
        return;
      }
    }
    const previous = this.active;
    const mode = registered?.mode ?? this.view.mode;
    if (
      input.replay &&
      (mode !== "full" || input.mode !== undefined || this.turn?.job === input.job)
    )
      return;
    if (input.mode !== undefined && input.mode !== mode) return;
    const summary = !preview && mode === "summary";
    if (summary && !input.final) return;
    if (this.retired.has(key)) return;
    if (previous?.key === key) {
      if (
        previous.owner !== owner ||
        previous.input.job !== input.job ||
        previous.input.final ||
        input.revision <= previous.input.revision
      )
        return;
      if (previous.mode !== mode) return;
      if (!applyRevision(previous, input)) {
        this.view.error = "Reply changed during playback. Replay the updated reply.";
        void this.stop();
        return;
      }
      this.pump(previous);
      return;
    }
    if (input.sourceOffset) throw new Error("Missing readback prefix.");
    if (!registered) void this.stop();
    const job = createJob({ key, mode, owner, valid, input, summary }, registered);
    this.active = job;
    showPlayback(this.view, job);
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
        if (this.active !== job) return;
        this.view.error = job.summary
          ? `Summary unavailable. ${this.view.error ?? "Choose a verified local text generation model."}`
          : (this.view.error ?? "Readback unavailable. Check your local voice and audio output.");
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
    if (!job.checkedVoice) {
      await this.inventory.scan(this.barrier);
      job.checkedVoice = true;
    }
    if (!this.current(job)) return;
    const { voice, includeCode, includeUrls, includePaths } = this.view;
    if (
      !this.view.voices.length ||
      (voice ? !this.view.voices.some((v) => v.id === voice) : this.view.error)
    )
      throw new Error("Voice unavailable");
    if (job.summary) {
      if (!job.input.text.trim() || Buffer.byteLength(job.input.text) > 32768)
        throw new Error("Summary unavailable");
      const lease = await job.lease;
      if (!this.current(job)) return;
      if (!lease) throw new Error("Summary unavailable");
      const text = await this.summarize(job.input.text, job.abort.signal, lease);
      if (!this.current(job)) return;
      job.input = { ...job.input, text };
      job.summary = false;
      this.view.status = "speaking";
      this.publish();
    }
    while (this.current(job) && this.view.status === "speaking") {
      job.rerun = false;
      const input = job.input;
      const base = job.base;
      if (job.offset === Buffer.byteLength(input.text)) {
        if (input.final) this.retire();
        return;
      }
      const boundary = phraseBoundary();
      job.boundary = boundary;
      let response: Awaited<ReturnType<typeof this.worker.phrase>>;
      try {
        response = await this.worker.phrase({
          id: randomUUID(),
          text: input.text,
          offset: job.offset,
          final: input.final,
          voice,
          rate: this.view.rate,
          includeCode,
          includeUrls,
          includePaths,
          language: readbackLanguage(this.state.preferences.language),
        });
        if (response.type === "spoken") {
          resetClause(job);
          job.offset = base + response.offset - job.base;
          if (this.current(job) && job.mode === "full") {
            this.view.spokenBytes = base + response.offset;
            this.publish();
          }
        }
      } finally {
        if (job.boundary === boundary) job.boundary = undefined;
        boundary.resolve();
      }
      if (!this.current(job)) return;
      if (response.type === "waiting") {
        if (input.final) throw new Error("Incomplete playback");
        if (
          job.retried &&
          input === job.input &&
          Buffer.byteLength(input.text) - job.offset > 32768
        ) {
          this.view.error = "No safe speech boundary. Retry this reply.";
          throw new Error("Readback window stalled");
        }
        retryClause(job, () => {
          if (this.active === job) this.pump(job);
        });
        if (input !== job.input) continue;
        return;
      }
      if (response.type === "done") return this.retire();
    }
  }
}
