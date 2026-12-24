import { lstat, mkdir, open, statfs, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import type { VoiceModel } from "@bigbud/contracts/voice";
import { runtimeArchive } from "./pack.manifest";
import { validId } from "./preferences";
import { downloadReserve, partialPath } from "./storage";

export const kittenLexiconUrl =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/lexicon-en-us.txt";

export interface Artifact extends VoiceModel {
  revision: string;
  filename: string;
  sha256: string;
}
export function isArtifact(input: unknown): input is Artifact {
  if (!input || typeof input !== "object") return false;
  const a = input as Artifact;
  return (
    validId(a.id) &&
    typeof a.name === "string" &&
    typeof a.license === "string" &&
    typeof a.filename === "string" &&
    /^[\w-][\w.-]+\.(gguf|bin)$/.test(a.filename) &&
    typeof a.repository === "string" &&
    /^[\w-]+\/[\w.-]+$/.test(a.repository) &&
    /^[a-f0-9]{40}$/.test(a.revision) &&
    /^[a-f0-9]{64}$/.test(a.sha256) &&
    Number.isSafeInteger(a.bytes) &&
    a.bytes > 0 &&
    a.bytes < 4_000_000_000 &&
    Array.isArray(a.languages) &&
    a.languages.every((l) => typeof l === "string") &&
    [a.installed, a.external, a.live].every((b) => typeof b === "boolean")
  );
}
export function trustedUrl(url: URL) {
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    (url.hostname === "huggingface.co" ||
      url.hostname.endsWith(".huggingface.co") ||
      url.hostname.endsWith(".hf.co"))
  );
}
async function request(url: URL, offset: number, signal: AbortSignal, github: boolean) {
  for (let redirect = 0; redirect < 6; redirect++) {
    signal.throwIfAborted();
    const trusted = github
      ? redirect === 0 ||
        (url.origin === "https://release-assets.githubusercontent.com" &&
          !url.username &&
          !url.password)
      : trustedUrl(url);
    if (!trusted) throw new Error("Untrusted speech download host");
    const res = await fetch(url, {
      headers: { "accept-encoding": "identity", ...(offset ? { range: `bytes=${offset}-` } : {}) },
      redirect: "manual",
      signal,
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    return res;
  }
  throw new Error("Voice download redirected too many times");
}
export async function download(
  root: string,
  a: Artifact,
  signal: AbortSignal,
  progress: (received: number) => void,
) {
  if (!isArtifact(a)) throw new Error("Unknown voice model");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const url = new URL(`https://huggingface.co/${a.repository}/resolve/${a.revision}/${a.filename}`);
  return transferPartial(root, partialPath(root, a), a.bytes, url, signal, progress);
}

// The caller pins the initial asset. STT always constructs its own Hugging Face URL.
export async function transferPartial(
  root: string,
  file: string,
  bytes: number,
  url: URL,
  signal: AbortSignal,
  progress: (received: number) => void,
) {
  const github =
    url.origin === "https://github.com" &&
    !url.username &&
    !url.password &&
    (url.href === kittenLexiconUrl || url.href === runtimeArchive.url);
  signal.throwIfAborted();
  const before = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (before && (!before.isFile() || before.nlink !== 1)) throw new Error("Invalid download file");
  const handle = await open(
    file,
    before ? constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) : "wx+",
    0o600,
  );
  let corrupt: { dev: number; ino: number } | undefined;
  try {
    const stat = await handle.stat();
    const current = await lstat(file);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      !current.isFile() ||
      current.dev !== stat.dev ||
      current.ino !== stat.ino
    )
      throw new Error("Invalid download file");
    let offset = stat.size;
    if (offset > bytes) {
      await handle.truncate(0);
      offset = 0;
    }
    const disk = await statfs(root);
    if (offset < bytes && disk.bavail * disk.bsize < bytes - offset + downloadReserve)
      throw new Error("Insufficient disk space for speech model");
    if (offset < bytes) {
      const response = await request(url, offset, signal, github);
      if (response.status === 200 && offset) {
        try {
          await handle.truncate(0);
          offset = 0;
          const remaining = await statfs(root);
          if (remaining.bavail * remaining.bsize < bytes + downloadReserve)
            throw new Error("Insufficient disk space for speech model");
        } catch (error) {
          await response.body?.cancel();
          throw error;
        }
      }
      if (
        !response.body ||
        !(
          response.status === 200 ||
          (response.status === 206 &&
            response.headers.get("content-range") === `bytes ${offset}-${bytes - 1}/${bytes}`)
        )
      ) {
        await response.body?.cancel();
        throw new Error("Voice model download unavailable");
      }
      const reader = response.body.getReader();
      let last = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          signal.throwIfAborted();
          if (offset + value.length > bytes) {
            corrupt = stat;
            throw new Error("Model exceeds expected size");
          }
          let position = 0;
          while (position < value.length) {
            const { bytesWritten } = await handle.write(
              value,
              position,
              value.length - position,
              offset,
            );
            if (!bytesWritten) throw new Error("Voice download stalled");
            offset += bytesWritten;
            position += bytesWritten;
          }
          if (Date.now() - last > 150) {
            progress(offset);
            last = Date.now();
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    }
    if (offset !== bytes) throw new Error("Incomplete voice download");
    signal.throwIfAborted();
    await handle.sync();
    progress(offset);
  } finally {
    await handle.close();
    if (corrupt) {
      const current = await lstat(file).catch(() => null);
      if (current?.isFile() && current.dev === corrupt.dev && current.ino === corrupt.ino)
        await unlink(file);
    }
  }
}
