import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  encodeVoiceFrame,
  maxVoiceFrameBytes,
  VoiceFrames,
} from "../../../apps/desktop/src/voice/protocol.ts";
import {
  type DesktopBuildPlatform,
  verifyPackagedCodeSignature,
} from "../packaged-workspace-agent.ts";
import {
  assertWorkspaceAgentArtifactTarget,
  findDesktopWorkspaceAgentTarget,
} from "../workspace-agent-target.ts";

export function assertTtsReady(output: Buffer) {
  const events: Record<string, unknown>[] = [];
  new VoiceFrames().push(output, (event) => events.push(event));
  const ready = events[0];
  if (
    !ready ||
    events.length !== 1 ||
    output.readUInt32LE() !== output.length - 4 ||
    ready.type !== "ready" ||
    ready.version !== 1 ||
    ready.maxBytes !== maxVoiceFrameBytes ||
    typeof ready.epoch !== "string" ||
    !ready.epoch ||
    ready.sequence !== 0 ||
    !Array.isArray(ready.capabilities) ||
    ready.capabilities.length !== 1 ||
    ready.capabilities[0] !== "tts"
  )
    throw new Error("Expected a single voice TTS readiness frame");
}

export function smokeVoiceTts(binary: string) {
  // EOF after hello shuts down the worker without enumerating voices or opening audio.
  const result = spawnSync(binary, ["--tts"], {
    input: encodeVoiceFrame({ type: "hello", version: 1 }),
    timeout: 10000,
    killSignal: "SIGKILL",
    maxBuffer: maxVoiceFrameBytes + 4,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`Voice TTS worker exited with ${result.signal ?? result.status}`);
  assertTtsReady(result.stdout);
}

function checkName(name: string) {
  if (
    /^(?:model(?:\.int8)?\.onnx|voices\.bin|runtime\.tar\.bz2|(?:lib)?(?:sherpa-onnx|onnxruntime).*(?:\.dll|\.dylib|\.so(?:\.\d+)*))$/i.test(
      name,
    )
  )
    throw new Error(`On-demand voice asset bundled: ${name}`);
}

// Electron ASAR stores its JSON file index in two nested Chromium pickles.
// Read only the bounded index, never extract or execute archive contents.
function checkAsar(path: string) {
  const fd = openSync(path, "r");
  try {
    const header = Buffer.alloc(16);
    if (readSync(fd, header) !== 16) throw new Error("Truncated ASAR header");
    const length = header.readUInt32LE(12);
    if (!length || length > 32 * 1024 * 1024) throw new Error("Invalid ASAR index size");
    const index = Buffer.alloc(length);
    if (readSync(fd, index) !== length) throw new Error("Truncated ASAR index");
    type Entry = { files?: Record<string, Entry> };
    function walk(files: Record<string, Entry>) {
      for (const [name, entry] of Object.entries(files)) {
        checkName(name);
        if (entry.files) walk(entry.files);
      }
    }
    walk(JSON.parse(index.toString("utf8")).files);
  } finally {
    closeSync(fd);
  }
}

export function checkVoiceResources(directory: string) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    checkName(entry.name);
    const path = join(directory, entry.name);
    if (entry.isDirectory()) checkVoiceResources(path);
    if (entry.name === "app.asar") {
      if (!entry.isFile()) throw new Error("Invalid app.asar");
      checkAsar(path);
    }
  }
}

export function verifyPackagedVoice(
  server: string,
  platform: DesktopBuildPlatform,
  arch: string,
  signed: boolean,
  publisher: string | undefined,
) {
  const target = findDesktopWorkspaceAgentTarget(platform, arch);
  if (!target) throw new Error("Unsupported voice target");
  const root = join(server, "voice");
  const bin = join(root, "bin");
  const names = ["bigbud-voice", "bigbud-voice-target"];
  if (platform === "mac") names.push("bigbud-voice-speech");
  if (
    !lstatSync(root).isDirectory() ||
    !lstatSync(bin).isDirectory() ||
    readdirSync(root).length !== 1 ||
    readdirSync(bin).length !== names.length
  )
    throw new Error("Unexpected packaged voice layout");
  checkVoiceResources(dirname(server));
  const suffix = platform === "win" ? ".exe" : "";
  for (const name of names) {
    const path = join(bin, name + suffix);
    if (!lstatSync(path).isFile()) throw new Error(`Invalid packaged voice executable: ${name}`);
    assertWorkspaceAgentArtifactTarget(path, target);
    if (signed && platform !== "linux") verifyPackagedCodeSignature(path, platform, publisher);
  }
  smokeVoiceTts(join(bin, "bigbud-voice" + suffix));
}
