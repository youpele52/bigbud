import assets from "./pack.assets.json";
export const packFiles = {
  kokoro: assets.kokoro,
  kitten: assets.kitten,
  "kitten-micro": assets["kitten-micro"],
  "kitten-mini": assets["kitten-mini"],
  "kokoro-full": assets["kokoro-full"],
  pocket: assets.pocket,
} as const;

const arm64 = {
  files: assets.runtime,
  archive: assets.archive,
  memberDirectory: "sherpa-onnx-v2.0.4-osx-arm64-shared-lib/lib",
};
const runtimes = new Map(Object.entries({ "darwin-arm64": arm64, ...assets.runtimes }));
export function voiceRuntimeFor(platform: string, arch: string) {
  return runtimes.get(`${platform}-${arch}`);
}
const runtime = voiceRuntimeFor(process.platform, process.arch);
export const supportedVoiceRuntime = runtime !== undefined;
export const runtimeFiles = runtime?.files ?? [];
export const runtimeMemberDirectory = runtime?.memberDirectory;
// Keep progress accounting and imports usable on unsupported hosts without a download URL.
export const runtimeArchive = runtime?.archive ?? { name: "", url: "", bytes: 0, sha256: "" };
