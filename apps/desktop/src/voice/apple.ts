import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { VoiceModel } from "@bigbud/contracts/voice";

export async function appleSpeech(
  binary: string,
  language: string,
  install: boolean,
  signal: AbortSignal,
): Promise<VoiceModel | null> {
  if (process.platform !== "darwin" || language === "auto") return null;
  const { stdout } = await promisify(execFile)(binary, [install ? "install" : "status", language], {
    timeout: install ? 900_000 : 8000,
    signal,
    maxBuffer: 512,
    env: { PATH: "/usr/bin:/bin" },
  });
  if (stdout !== "installed" && stdout !== "available") return null;
  return {
    id: "apple-speech",
    name: "Apple Speech",
    languages: [language],
    bytes: 0,
    live: false,
    installed: stdout === "installed",
    external: true,
    license: "Managed by macOS",
    repository: "",
  };
}
