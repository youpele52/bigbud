import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { lstat, statfs, unlink } from "node:fs/promises";
import type { VoiceState } from "@bigbud/contracts/voice";
import type { VoiceSettings } from "./preferences";
import { validId } from "./preferences";
import { packagePartials } from "./packageModel";

const folderId = (path: string) => createHash("sha256").update(path).digest("hex");
export const downloadReserve = 256 * 1024 * 1024;

export function partialPath(
  root: string,
  model: Pick<VoiceState["models"][number], "id" | "sha256">,
) {
  if (!validId(model.id) || !model.sha256 || !/^[a-f0-9]{64}$/.test(model.sha256))
    throw new Error("Invalid model identity");
  return join(root, `${model.id}.${model.sha256}.partial`);
}

export function fitsStorage(
  models: VoiceState["models"],
  storage: NonNullable<VoiceState["storage"]>,
) {
  let required = 0;
  for (const model of models) {
    if (model.installed) continue;
    const partial = storage.partials[model.id] ?? 0;
    required += partial > model.bytes ? model.bytes : model.bytes - partial;
    if (model.runtimeRequired) required += model.bytes; // Rust stages a verified private copy before promotion.
  }
  return !required || storage.freeBytes >= required + downloadReserve;
}

export async function voiceStorage(
  root: string,
  settings: VoiceSettings,
  models: VoiceState["models"],
): Promise<NonNullable<VoiceState["storage"]>> {
  const disk = await statfs(root);
  const partials: Record<string, number> = {};
  let managedBytes = 0;
  for (const a of models) {
    if (a.installed && !a.external) managedBytes += a.bytes;
    if (!a.sha256) continue;
    for (const path of a.runtimeRequired ? packagePartials(root, a) : [partialPath(root, a)]) {
      const stat = await lstat(path).catch(() => null);
      if (stat?.isFile() && stat.nlink === 1 && stat.size > 0) {
        partials[a.id] = (partials[a.id] ?? 0) + stat.size;
        managedBytes += stat.size;
      }
    }
  }
  return {
    freeBytes: disk.bavail * disk.bsize,
    managedBytes,
    partials,
    folders: settings.roots.map((path) => ({ id: folderId(path), name: basename(path) })),
    forgotten: settings.forgotten,
  };
}

export async function updateStorage(
  root: string,
  settings: VoiceSettings,
  state: VoiceState,
  action: "forget" | "restore" | "discard" | "forget-folder",
  key: string,
) {
  if (state.status !== "idle" || state.scanning || state.download)
    throw new Error("Wait for voice to finish.");
  const roots = settings.roots;
  if (action === "forget-folder") {
    const index = roots.findIndex((path) => folderId(path) === key);
    if (!Number.isInteger(index) || index < 0 || index >= roots.length)
      throw new Error("Unknown folder");
    settings.save(
      state.preferences,
      roots.filter((_, i) => i !== index),
    );
    return;
  }
  if (!validId(key)) throw new Error("Invalid model");
  const model = state.models.find((a) => a.id === key);
  if (!model || key === "apple-speech") throw new Error("Unknown speech download");
  if (action === "discard") {
    for (const path of model.runtimeRequired
      ? packagePartials(root, model)
      : [partialPath(root, model)]) {
      const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (model.runtimeRequired && error.code === "ENOENT") return null;
        throw error;
      });
      if (!stat) continue;
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid partial download");
      await unlink(path);
    }
    return;
  }
  if (
    action === "forget" &&
    (!model.external || state.preferences.model === model.id || model.id === "speech-detector")
  )
    throw new Error("Deactivate the model first.");
  const ignored = settings.forgotten.filter((id) => id !== key);
  if (action === "forget") ignored.push(key);
  settings.save(state.preferences, roots, ignored);
}
