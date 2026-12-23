/**
 * Local launch parity (plan §15 S6, §12). A terminal in the local Rust host must start exactly
 * like the in-process node-pty terminal it replaces: the real platform, the server's full spawn
 * environment (login-shell environment, requested `PATH`, lowercase names such as `http_proxy`,
 * and the pane shell-integration variables), and `local_launch`, so the host honours that
 * environment instead of the remote allowlist.
 *
 * Unix pane shell integration is environment-only (`ZDOTDIR`, `PROMPT_COMMAND`, `XDG_DATA_DIRS`,
 * hook paths). It is switched on by carrying those variables, not by the execution-host intent's
 * `integration` field, which stays `"disabled"`: the host itself never injects an integration.
 *
 * @module localTerminalHost.launchSpec
 */
import { realpathSync } from "node:fs";
import { join, win32 } from "node:path";

import type { ShellHostScope } from "@bigbud/contracts/workspace/terminalShell.ts";

import type { RemoteAgentPtyCreateDefaults } from "../remote-agent/remoteAgentPtyClient.lifecycle.ts";
import {
  parseRemoteAgentShellLaunch,
  type RemoteAgentShellLaunch,
} from "../remote-agent/remoteAgentShellLaunch.ts";
import {
  LOCAL_SHELL_HOST,
  shellKind,
  shellProfileId,
} from "../terminal/Layers/ShellProfiles.identity.ts";
import { localShellCandidates } from "../terminal/Layers/ShellProfiles.local.ts";
import {
  POWERSHELL_INTEGRATION_FILE,
  powershellIntegrationArgs,
} from "../terminal/shellIntegration/shellIntegration.powershell.ts";
import type { PtySpawnInput } from "../terminal/Services/PTY.ts";
import { shellIntegrationEnvIsStable } from "../terminal/shellIntegration/shellIntegration.ts";
import { resolveCommandPath } from "../utils/commandPath.ts";
import { UNIX_SHELL_NAMES, UNIX_SHELL_ROOTS } from "../terminal/Layers/ShellProfiles.candidates.ts";
import { LOCAL_TERMINAL_HOST_TARGET_ID } from "./localTerminalHost.paths.ts";

/** Mirrors the R5 local-launch validator (`protocol_helpers.environment.rs`). */
export const LOCAL_LAUNCH_MAX_ENTRIES = 512;
export const LOCAL_LAUNCH_MAX_BYTES = 256 * 1024;
export const LOCAL_LAUNCH_MAX_VALUE_BYTES = 16 * 1024;
const POSIX_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Every host PTY is lifecycle-managed and launched with the local environment. */
export const LOCAL_TERMINAL_HOST_LIFECYCLE: RemoteAgentPtyCreateDefaults = Object.freeze({
  lifecycleManaged: true,
  localLaunch: true,
});

export type LocalTerminalHostPlatform = "darwin" | "linux" | "win32";

/** A launch spec the host cannot honour unchanged; the terminal runs in-process instead. */
export class LocalTerminalHostLaunchSpecError extends Error {
  readonly _tag = "LocalTerminalHostLaunchSpecError";
}

export function localTerminalHostPlatform(
  platform: NodeJS.Platform = process.platform,
): LocalTerminalHostPlatform {
  if (platform === "darwin" || platform === "linux" || platform === "win32") return platform;
  throw new LocalTerminalHostLaunchSpecError(`The terminal host does not run on ${platform}.`);
}

export function localTerminalHostShellHost(target: string): ShellHostScope {
  if (target !== LOCAL_TERMINAL_HOST_TARGET_ID)
    throw new Error("A local terminal host shell must name the local terminal host.");
  return { kind: "agent", hostId: LOCAL_TERMINAL_HOST_TARGET_ID };
}

/**
 * The server's spawn environment as `local_launch` entries, in insertion order. Like node-pty,
 * `PWD` names the requested cwd, so shells keep its logical spelling (`/tmp/x`) although the host
 * starts them in the canonical directory (`/private/tmp/x`). Entries the host would skip (a
 * non-POSIX name such as `BASH_FUNC_x%%`, a value over 16 KiB, or a NUL byte, which would fail
 * the whole create) are dropped here so the host never logs them. An environment over the host's
 * entry or size cap cannot launch unchanged and throws.
 */
export function localTerminalHostLaunchEnvironment(
  environment: NodeJS.ProcessEnv,
  cwd?: string,
): ReadonlyArray<{ readonly name: string; readonly value: string }> {
  const entries: Array<{ readonly name: string; readonly value: string }> = [];
  let bytes = 0;
  const source = cwd === undefined ? environment : { ...environment, PWD: cwd };
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || !POSIX_NAME.test(name) || value.includes("\0")) continue;
    const size = Buffer.byteLength(value);
    if (size > LOCAL_LAUNCH_MAX_VALUE_BYTES) continue;
    bytes += Buffer.byteLength(name) + size;
    entries.push({ name, value });
  }
  if (entries.length > LOCAL_LAUNCH_MAX_ENTRIES)
    throw new LocalTerminalHostLaunchSpecError(
      `The terminal environment has ${entries.length} entries; the terminal host accepts ${LOCAL_LAUNCH_MAX_ENTRIES}.`,
    );
  if (bytes > LOCAL_LAUNCH_MAX_BYTES)
    throw new LocalTerminalHostLaunchSpecError(
      "The terminal environment exceeds the terminal host's 256 KiB limit.",
    );
  return entries;
}

/** Server-resolved local candidate as immutable Rust launch intent on the real platform. */
export function localTerminalHostShellLaunch(
  input: Pick<PtySpawnInput, "shell" | "args" | "cwd" | "env" | "shellProfile">,
  platform: LocalTerminalHostPlatform = localTerminalHostPlatform(),
  stateDir?: string,
): RemoteAgentShellLaunch {
  const host = localTerminalHostShellHost(LOCAL_TERMINAL_HOST_TARGET_ID);
  const args = [...(input.args ?? [])];
  const executable = (
    platform === "win32" ? win32.isAbsolute(input.shell) : input.shell.startsWith("/")
  )
    ? input.shell
    : resolveCommandPath(input.shell, { platform, env: input.env });
  if (!executable) throw new Error("The requested terminal shell is unavailable on this computer.");
  if (platform === "win32") {
    const trusted = localShellCandidates("win32", {
      ProgramFiles: process.env.ProgramFiles,
      SystemRoot: process.env.SystemRoot,
    }).some((candidate) => candidate.toLowerCase() === executable.toLowerCase());
    if (!trusted) throw new LocalTerminalHostLaunchSpecError("Untrusted Windows terminal shell.");
    if (args.length > 0) {
      const dir = input.env.BIGBUD_SHELL_INTEGRATION_DIR;
      const file = input.env.BIGBUD_POWERSHELL_INTEGRATION;
      const expected = powershellIntegrationArgs(executable, [], file);
      if (
        !stateDir ||
        !dir ||
        !shellIntegrationEnvIsStable(input.env, stateDir) ||
        file !== join(dir, POWERSHELL_INTEGRATION_FILE) ||
        /[\r\n]/.test(file) ||
        file.includes("\0") ||
        !expected ||
        args.length !== expected.length ||
        args.some((arg, index) => arg !== expected[index])
      )
        throw new LocalTerminalHostLaunchSpecError("Unsupported Windows shell arguments.");
    }
  }
  const profile = input.shellProfile;
  if (profile?.selection.kind === "profile") {
    if (
      profile.host.kind !== "local" ||
      profile.host.hostId !== LOCAL_SHELL_HOST.hostId ||
      profile.profileId !==
        shellProfileId(LOCAL_SHELL_HOST, executable, platform === "win32" ? [] : args, platform) ||
      profile.kind !== shellKind(executable, platform)
    )
      throw new Error("The selected local shell profile does not match its resolved candidate.");
  }
  return parseRemoteAgentShellLaunch({
    version: 1,
    cwd: input.cwd,
    executable,
    args,
    platform,
    integration: "disabled",
    requestedProfile: {
      host,
      profileId: shellProfileId(host, executable, args, platform),
      kind: shellKind(executable, platform),
    },
  });
}

/**
 * Mirrors the host's exact-profile check (`session/pty_profile.rs`): a known shell name in a
 * trusted root (or that root's physical spelling), with zsh's fixed arguments only. A custom
 * shell outside it runs in-process instead of failing on the host (coordinator decision, S6).
 */
export function localTerminalHostShellAllowed(
  executable: string,
  args: ReadonlyArray<string>,
  realpath: (path: string) => string | undefined = safeRealpath,
): boolean {
  const name = UNIX_SHELL_NAMES.find((candidate) =>
    UNIX_SHELL_ROOTS.some((root) => {
      if (executable === `${root}/${candidate}`) return true;
      const physical = realpath(root);
      return physical !== undefined && executable === `${physical}/${candidate}`;
    }),
  );
  if (!name) return false;
  const expected = name === "zsh" ? ["-o", "nopromptsp"] : [];
  return args.length === expected.length && args.every((arg, index) => arg === expected[index]);
}

function safeRealpath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

export interface LocalTerminalHostLaunchSpec {
  readonly shellLaunch: RemoteAgentShellLaunch;
  readonly environment: ReadonlyArray<{ readonly name: string; readonly value: string }>;
  readonly hostLifecycle: RemoteAgentPtyCreateDefaults;
}

/**
 * The complete create intent for a new host terminal. A terminal outlives the backend in the
 * host, so its hook environment must name files under `<stateDir>` (the content-addressed
 * shell-integration root), which every later backend reinstalls at the same path. A spec that
 * cannot hold (unstable hook paths, an oversized environment) throws
 * `LocalTerminalHostLaunchSpecError`, and the caller runs that terminal in-process.
 */
export function localTerminalHostLaunchSpec(
  input: Pick<PtySpawnInput, "shell" | "args" | "cwd" | "env" | "shellProfile">,
  options: { readonly stateDir: string; readonly platform?: NodeJS.Platform },
): LocalTerminalHostLaunchSpec {
  const platform = localTerminalHostPlatform(options.platform);
  if (!shellIntegrationEnvIsStable(input.env, options.stateDir))
    throw new LocalTerminalHostLaunchSpecError(
      "The terminal hook environment is not under the server state directory.",
    );
  const shellLaunch = localTerminalHostShellLaunch(input, platform, options.stateDir);
  if (
    platform !== "win32" &&
    !localTerminalHostShellAllowed(shellLaunch.executable, shellLaunch.args)
  )
    throw new LocalTerminalHostLaunchSpecError(
      "The terminal shell is outside the terminal host's trusted shell list.",
    );
  return {
    shellLaunch,
    environment: localTerminalHostLaunchEnvironment(input.env, input.cwd),
    hostLifecycle: LOCAL_TERMINAL_HOST_LIFECYCLE,
  };
}

export type LocalTerminalHostLaunchPlan =
  | { readonly kind: "host"; readonly spec: LocalTerminalHostLaunchSpec }
  | { readonly kind: "in-process"; readonly reason: string };

/** Whether a new terminal can launch in the host unchanged; other launch errors still throw. */
export function planLocalTerminalHostLaunch(
  input: Pick<PtySpawnInput, "shell" | "args" | "cwd" | "env" | "shellProfile">,
  options: { readonly stateDir: string; readonly platform?: NodeJS.Platform },
): LocalTerminalHostLaunchPlan {
  try {
    return { kind: "host", spec: localTerminalHostLaunchSpec(input, options) };
  } catch (cause) {
    if (cause instanceof LocalTerminalHostLaunchSpecError)
      return { kind: "in-process", reason: cause.message };
    throw cause;
  }
}
