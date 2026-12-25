import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { ReadbackState, VoicePackCommand, VoicePackId } from "@bigbud/contracts/voice";
import { discoverExternal, type PackLocations } from "./pack.external";
import { packFiles, runtimeArchive } from "./pack.manifest";
import { installPack, verifyPack, removePack, preparePack } from "./pack.storage";
import { installRuntime, verifyRuntime, removeRuntime } from "./pack.runtime";

async function exists(path: string) {
  return lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );
}
const probeError = "Voice runtime could not start on this computer.";
const voiceInUse = "Voice in use";
const apache = "Apache-2.0 model";
// Speaker indexes are saved in preferences, so never reorder a pack's speakers.
const catalog = [
  { id: "kokoro", name: "Kokoro INT8", speakers: 54, recommended: true, license: apache },
  { id: "kitten", name: "Kitten Nano INT8", speakers: 8, recommended: true, license: apache },
  { id: "kitten-micro", name: "Kitten Micro", speakers: 8, recommended: false, license: apache },
  { id: "kitten-mini", name: "Kitten Mini", speakers: 8, recommended: false, license: apache },
  {
    id: "kokoro-full",
    name: "Kokoro full quality",
    speakers: 54,
    recommended: false,
    license: apache,
  },
  {
    id: "pocket",
    name: "Pocket TTS",
    speakers: 2,
    recommended: false,
    license: "CC BY 4.0 model; voices CC BY 4.0 or CC0",
    credit:
      "Pocket TTS by Kyutai, converted to ONNX. Voices by Alba MacKenna and Peter Yearsley, from Kyutai’s collection.",
    fixedRate: true,
  },
] as const;
const speakerNames: Partial<Record<VoicePackId, readonly string[]>> = {
  pocket: ["Alba", "Peter"],
};

export function speakers(view: ReadbackState) {
  return (view.packs ?? []).flatMap((pack) =>
    pack.installed
      ? Array.from({ length: pack.speakers }, (_, index) => ({
          id: `neural:${pack.id}:${index}`,
          name: `${pack.name} · ${speakerNames[pack.id]?.[index] ?? index + 1}`,
          language: "en-US",
        }))
      : [],
  );
}

export class VoicePacks {
  private task?: AbortController | undefined;
  private closed = false;
  private removing = false;
  private initialized?: Promise<void> | undefined;
  constructor(
    private root: string,
    private view: ReadbackState,
    private publish: () => void,
    private unload: () => Promise<void>,
    private external: PackLocations = {},
    private folders: () => readonly string[] = () => [],
    private probe: () => Promise<boolean> = async () => true,
    // Pack folders of other bigbud builds: searched like user folders, and
    // their runtimes are copied after verification instead of downloading.
    private siblings: readonly string[] = [],
  ) {}
  private sources() {
    return [...this.folders(), ...this.siblings];
  }
  get mutating() {
    return this.removing || Boolean(this.task);
  }
  ready() {
    return (this.initialized ??= this.refresh());
  }
  async rescan(change: () => void | Promise<void>) {
    if (this.closed || this.mutating || this.view.status !== "idle")
      throw new Error("Voice packs busy");
    this.removing = true;
    try {
      await this.initialized;
      if (this.closed) return;
      await this.unload();
      if (this.closed) return;
      const hadRoots = this.folders().length > 0;
      await change();
      for (const { id } of catalog) delete this.external[id];
      try {
        if (hadRoots && !this.folders().length && !this.closed) await this.removeUnusedRuntime();
      } catch {
        this.view.packError = "Could not remove unused voice runtime files.";
      }
      if (!this.closed) await (this.initialized = this.refresh());
    } finally {
      this.removing = false;
    }
  }
  close() {
    this.closed = true;
    this.task?.abort();
  }
  private async refresh() {
    try {
      const verified = await verifyRuntime(this.root);
      if (this.closed) return;
      const runtime = verified && (await this.probe().catch(() => false));
      if (verified && !runtime) this.view.packError = probeError;
      else if (this.view.packError === probeError) this.view.packError = null;
      const packs = [];
      const locations: PackLocations = {};
      for (const pack of catalog) {
        const managed = await exists(join(this.root, pack.id));
        const source = managed
          ? undefined
          : await discoverExternal(this.sources(), this.root, pack.id);
        if (source) locations[pack.id] = source;
        const model = Boolean(source) || (await verifyPack(this.root, pack.id));
        const installed = runtime && model;
        const runtimeOnly = model && !runtime;
        const bytes =
          (runtimeOnly ? 0 : packFiles[pack.id].reduce((sum, file) => sum + file.bytes, 0)) +
          (verified ? 0 : runtimeArchive.bytes);
        const damaged = !model && managed;
        const partial = !model && (await exists(join(this.root, `.${pack.id}.installing`)));
        packs.push({
          ...pack,
          external: Boolean(source),
          bytes: verified && !runtime ? 0 : bytes,
          installed,
          runtimeOnly,
          damaged,
          partial,
        });
      }
      if (this.closed) return;
      if (!this.removing && catalog.some(({ id }) => locations[id] !== this.external[id])) {
        this.removing = true;
        try {
          await this.unload();
        } finally {
          this.removing = false;
        }
      }
      if (this.closed) return;
      for (const { id } of catalog) delete this.external[id];
      Object.assign(this.external, locations);
      this.view.runtimeRemovable =
        !packs.some((pack) => pack.installed || (verified && pack.runtimeOnly)) &&
        (verified ||
          (await exists(join(this.root, "runtime"))) ||
          (await exists(join(this.root, ".runtime.installing"))));
      this.view.packs = packs;
      this.view.voices = [
        ...this.view.voices.filter((v) => !v.id.startsWith("neural:")),
        ...speakers(this.view),
      ];
    } catch {
      this.initialized = undefined;
      this.view.runtimeRemovable = false;
      this.view.packs = [];
      this.view.voices = this.view.voices.filter((v) => !v.id.startsWith("neural:"));
      this.view.packError = "Could not verify local voice storage.";
    }
    if (!this.closed) this.publish();
  }
  private async removeUnusedRuntime() {
    if (Object.keys(this.external).length) return;
    for (const { id } of catalog) if (await exists(join(this.root, id))) return;
    if (!this.closed && this.view.status === "idle") await removeRuntime(this.root);
  }
  private async clearRuntime() {
    if (!this.view.runtimeRemovable || this.view.packs?.some((pack) => pack.installed))
      throw new Error("Runtime in use");
    // Never discard a complete runtime if a model appeared since the last scan.
    if (await verifyRuntime(this.root)) {
      if (Object.keys(this.external).length) throw new Error("Runtime in use");
      for (const { id } of catalog)
        if (
          (await verifyPack(this.root, id)) ||
          (await discoverExternal(this.sources(), this.root, id))
        )
          throw new Error("Runtime in use");
    }
    if (!this.closed && this.view.status === "idle") await removeRuntime(this.root);
  }
  async command(cmd: VoicePackCommand, valid: () => boolean) {
    if (cmd.type === "readback-pack-refresh") {
      if (!valid()) throw new Error("Focus voice settings.");
      return this.rescan(() => {
        this.view.packError = null;
      });
    }
    await this.ready();
    if (this.closed || !valid()) throw new Error("Focus voice settings.");
    const clear = cmd.type === "readback-pack-clear-runtime";
    const pack = clear ? undefined : this.view.packs?.find((p) => p.id === cmd.pack);
    if (!clear && !pack) throw new Error("Unknown voice pack");
    if (cmd.type === "readback-pack-cancel") {
      if (this.view.packDownload?.id === cmd.pack) this.task?.abort();
      return;
    }
    if (cmd.type === "readback-pack-remove" && pack?.external)
      throw new Error("External voice files are read-only.");
    if (cmd.type === "readback-pack-install" && pack?.bytes === 0) return;
    if (this.mutating || this.view.status !== "idle") throw new Error("Voice is busy");
    const task = new AbortController();
    this.task = task;
    this.view.packError = null;
    try {
      if (clear || cmd.type === "readback-pack-remove") {
        await this.unload();
        if (this.closed || this.view.status !== "idle" || !valid()) return;
        if (clear) await this.clearRuntime();
        else if (pack) {
          if (this.view.voice?.startsWith(`neural:${pack.id}:`)) throw new Error(voiceInUse);
          await removePack(this.root, pack.id);
          await this.removeUnusedRuntime();
        }
      } else if (pack && cmd.type === "readback-pack-install" && !pack.installed && !pack.damaged) {
        const progress = (received: number) => {
          if (this.closed || task.signal.aborted) return;
          this.view.packDownload = { id: pack.id, total: pack.bytes, received };
          this.publish();
        };
        progress(0);
        const bytes = packFiles[pack.id].reduce((sum, file) => sum + file.bytes, 0);
        await this.unload();
        task.signal.throwIfAborted();
        if (this.closed || this.view.status !== "idle" || !valid()) return;
        if (!pack.runtimeOnly && !pack.external) await preparePack(this.root, pack.id);
        await installRuntime(
          this.root,
          task.signal,
          progress,
          this.siblings.map((dir) => join(dir, "runtime")),
        );
        task.signal.throwIfAborted();
        if (!pack.runtimeOnly && !pack.external)
          await installPack(this.root, pack.id, task.signal, (n) =>
            progress(pack.bytes - bytes + n),
          );
      }
    } catch (error) {
      if (!task.signal.aborted)
        this.view.packError = clear
          ? "Could not remove unused voice runtime files."
          : cmd.type !== "readback-pack-remove"
            ? "Voice download or verification failed. Check your connection and free space, then retry."
            : error instanceof Error && error.message === voiceInUse
              ? "Could not remove the voice pack. Choose another voice first."
              : // Windows refuses to delete files another process holds open.
                "Could not remove the voice pack. Another bigbud build may be using it; close it and retry.";
    } finally {
      delete this.view.packDownload;
      if (!this.closed) await this.refresh();
      this.removing = false;
      this.task = undefined;
    }
  }
}
