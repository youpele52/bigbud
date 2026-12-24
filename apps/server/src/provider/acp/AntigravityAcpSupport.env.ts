/**
 * Spawn input and controlled environment for `agy acp` in bigbud's private profile (plan D2).
 *
 * Adapted from upstream t3code `antigravityAuthSupport.ts` (`antigravityEnvironment`,
 * `buildAntigravityAcpSpawnInput`, `resolveAntigravityCaBundle`). bigbud keeps the user's keyring
 * sign-in (D3(a)), so file token storage is not forced, and the API-key, GCP and `BROWSER`
 * helper branches are left behind. The fake `SSH_CONNECTION` turns a signed-out `authenticate`
 * hang into an immediate `-32603` "No browser is available here" (qualification G4).
 *
 * @module AntigravityAcpSupport.env
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { AcpSpawnInput } from "./AcpSessionRuntime.ts";

/** Joined beneath `--gemini-dir` by the CLI, even when given as an absolute path. */
export const ANTIGRAVITY_APP_DATA_DIR = "antigravity-acp";
export const ANTIGRAVITY_DEFAULT_BINARY = "agy";
export const ANTIGRAVITY_FAKE_SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";

/** Inherited keys that could point agy at another profile, account or API credential. */
const DROPPED_ENV_PREFIXES = ["GEMINI_", "GOOGLE_", "CLOUDSDK_", "GCLOUD_", "AGY_", "SSH_"];
const DROPPED_ENV_KEYS = new Set([
  "ANTIGRAVITY_HOME",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  // An inherited pipe whose owner exited makes Electron-as-Node print Crashpad errors.
  "CHROME_CRASHPAD_PIPE_NAME",
]);

/** `<stateDir>/providers/antigravity/default` (D2). */
export function resolveAntigravityProfileDirectory(stateDir: string): string {
  return NodePath.join(stateDir, "providers", "antigravity", "default");
}

/** Bundled TLS may look for certificates at paths absent on some Linux distributions. */
export function resolveAntigravityCaBundle(
  platform: NodeJS.Platform = process.platform,
  baseEnv: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = NodeFS.existsSync,
): string | undefined {
  if (platform !== "linux" || baseEnv.SSL_CERT_FILE || baseEnv.SSL_CERT_DIR) return undefined;
  for (const candidate of [
    baseEnv.NIX_SSL_CERT_FILE,
    "/etc/ssl/certs/ca-bundle.crt",
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/cert.pem",
  ]) {
    if (candidate && NodePath.isAbsolute(candidate) && exists(candidate)) return candidate;
  }
  return undefined;
}

export interface AntigravityEnvironmentInput {
  readonly profileDirectory: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  /** Defaults to `resolveAntigravityCaBundle(platform, baseEnv)`. */
  readonly caBundlePath?: string | undefined;
}

/**
 * The child's whole environment (spawned with `envMode: "replace"`): the base environment minus
 * the dropped keys (matched case-insensitively, as Windows treats keys), plus the profile.
 * The base environment object is never modified.
 */
export function buildAntigravityEnvironment(
  input: AntigravityEnvironmentInput,
): Record<string, string> {
  const baseEnv = input.baseEnv ?? process.env;
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (DROPPED_ENV_KEYS.has(upper) || DROPPED_ENV_PREFIXES.some((p) => upper.startsWith(p))) {
      continue;
    }
    environment[key] = value;
  }
  const caBundlePath =
    "caBundlePath" in input
      ? input.caBundlePath
      : resolveAntigravityCaBundle(input.platform ?? process.platform, baseEnv);
  return {
    ...environment,
    ...(caBundlePath ? { SSL_CERT_FILE: caBundlePath } : {}),
    GEMINI_HOME: input.profileDirectory,
    // agy's troubleshooting docs specify "true"; the interactive CLI keeps self-updating with "1".
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    SSH_CONNECTION: ANTIGRAVITY_FAKE_SSH_CONNECTION,
  };
}

export function antigravityAcpArgs(profileDirectory: string): ReadonlyArray<string> {
  return ["acp", "--gemini-dir", profileDirectory, "--app-data-dir", ANTIGRAVITY_APP_DATA_DIR];
}

export interface AntigravitySpawnInput extends AntigravityEnvironmentInput {
  readonly binaryPath: string | null | undefined;
  readonly cwd: string;
}

/** `agy acp --gemini-dir <profile> --app-data-dir antigravity-acp` with a replaced environment. */
export function buildAntigravityAcpSpawnInput(input: AntigravitySpawnInput): AcpSpawnInput {
  return {
    command: input.binaryPath?.trim() || ANTIGRAVITY_DEFAULT_BINARY,
    args: antigravityAcpArgs(input.profileDirectory),
    cwd: input.cwd,
    env: buildAntigravityEnvironment(input),
    envMode: "replace",
  };
}
