import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { OhMyPiSettings } from "@bigbud/contracts/core/settings.ts";
import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider";
import { resolveCommandPath } from "../../../utils/commandPath.ts";
import { metadataFingerprint } from "../../../orchestration/Layers/ThreadMetadataGeneration.policy.ts";

const endpoint = "https://api.openai.com/v1";
const api = "openai-responses";
export const metadataVersion = "19.8.9";

/** RPC logout accounts are not evidence of which credential a prompt will use.
 * Qualify only a fresh local profile with a single environment credential. */
export async function ohMyPiMetadataIdentity(
  selection: ModelSelection,
  config: OhMyPiSettings,
  env: NodeJS.ProcessEnv,
) {
  const key = env.OPENAI_API_KEY;
  if (
    process.platform === "win32" ||
    !config.enabled ||
    (config.binaryPath !== "omp" && !isAbsolute(config.binaryPath)) ||
    config.customModels.length ||
    selection.provider !== "ohMyPi" ||
    selection.subProviderID !== "openai" ||
    !/^gpt-[a-z0-9.-]+$/.test(selection.model) ||
    !key ||
    !/^sk-[A-Za-z0-9_-]+$/.test(key) ||
    Object.keys(env).some(
      (name) => name.startsWith("OPENAI_") && name !== "OPENAI_API_KEY" && env[name],
    )
  )
    return null;
  // Match the interactive launcher for the default bare name, but never let cwd
  // choose a scheduled executable. Resolve and fingerprint it again at dispatch.
  if (
    config.binaryPath === "omp" &&
    !env.PATH?.split(":").every((entry) => isAbsolute(entry) && entry.trim() === entry)
  )
    return null;
  const resolved = resolveCommandPath(config.binaryPath, { env });
  if (!resolved || !isAbsolute(resolved)) return null;
  const binaryPath = await realpath(resolved);
  const file = await stat(binaryPath, { bigint: true });
  if (!file.isFile() || binaryPath.trim() !== binaryPath) return null;
  return {
    binaryPath,
    accountIdentity: metadataFingerprint(["ohMyPi", "openai", "api-key", key]),
    transport: metadataFingerprint({
      version: metadataVersion,
      profile: "isolated-v1",
      selection,
      api,
      endpoint,
      binaryPath,
      configured: config.binaryPath,
      file: [file.dev, file.ino, file.size, file.ctimeNs].map(String),
    }),
  };
}

export function matchesMetadataEndpoint(model: Record<string, unknown>) {
  return model.api === api && model.baseUrl === endpoint && model.headers === undefined;
}
