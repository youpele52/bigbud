import { join } from "node:path";
import type { WebContents } from "electron";
import type { ReadbackCommand, VoiceState } from "@bigbud/contracts/voice";
import type { VoiceSettings } from "./preferences";
import { supportedVoiceRuntime } from "./pack.manifest";
import { VoicePacks } from "./pack.controller";
import { VoiceReadback } from "./readback";
import { TtsWorker } from "./ttsWorker";
import type { PackLocations } from "./pack.external";

interface Options {
  binary: string;
  root: string;
  directory: string;
  state: VoiceState;
  settings: VoiceSettings;
  publish: () => void;
  /** Voice folders of the other bigbud builds (see channelRoots.ts). */
  siblings: readonly string[];
}
export function createDesktopReadback({
  binary,
  root,
  directory,
  state,
  settings,
  publish,
  siblings,
}: Options) {
  const external: PackLocations = {};
  // Every build with a pinned runtime for this platform offers voice packs,
  // packaged or not. Packs and runtimes from other bigbud builds are reused
  // read-only after checksum verification.
  const packRoot = supportedVoiceRuntime ? join(directory, "tts-packs") : undefined;
  const siblingPacks = siblings.map((dir) => join(dir, "tts-packs"));
  const playback = new VoiceReadback(
    state,
    settings,
    new TtsWorker(binary, root, packRoot, external),
    publish,
  );
  // VoiceReadback owns state.readback; its view object is kept for the
  // session and only merged with preferences, so the flag persists.
  if (!packRoot) state.readback!.packsUnsupported = true;
  const packs = packRoot
    ? new VoicePacks(
        packRoot,
        state.readback!,
        publish,
        () => playback.releaseIdle(),
        external,
        () => settings.roots,
        () => TtsWorker.probeRuntime(binary, root, packRoot),
        siblingPacks,
      )
    : undefined;
  async function handleReadback(
    sender: WebContents,
    cmd: ReadbackCommand,
    valid: () => boolean,
    current: () => boolean,
    compact: boolean,
  ) {
    if (
      cmd.type === "readback-pack-refresh" ||
      cmd.type === "readback-pack-clear-runtime" ||
      cmd.type === "readback-pack-install" ||
      cmd.type === "readback-pack-remove" ||
      cmd.type === "readback-pack-cancel"
    ) {
      if (!packs || !current()) throw new Error("Voice packs unavailable");
      return packs.command(cmd, current);
    }
    // Revoking automatic speech must not wait behind network or storage work.
    const disabling =
      cmd.type === "readback-configure" &&
      ((cmd.preferences?.enabled === false &&
        Object.keys(cmd.preferences).every((key) => key === "enabled" || key === "acknowledged")) ||
        (cmd.preferences?.useChatModelFallback === false &&
          Object.keys(cmd.preferences).length === 1));
    if (cmd.type !== "readback-stop" && !disabling) {
      if (state.readback?.voice?.startsWith("neural:")) await packs?.ready();
      if (packs?.mutating) throw new Error("Voice pack update in progress.");
    }
    if (
      cmd.type === "readback-configure" &&
      typeof cmd.preferences?.voice === "string" &&
      cmd.preferences.voice.startsWith("neural:") &&
      !state.readback?.voices.some((v) => v.id === cmd.preferences.voice)
    )
      throw new Error("Voice pack unavailable.");
    return playback.command(sender, cmd, valid, !compact);
  }
  return { playback, packs, handleReadback };
}
