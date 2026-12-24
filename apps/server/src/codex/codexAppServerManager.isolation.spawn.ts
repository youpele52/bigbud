import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { isLocalExecutionTarget } from "../executionTargets.ts";
import {
  type PrivateLaunch,
  type PrivateLaunchRequest,
  privateDirs,
  privateLaunch,
  privateLaunchSync,
} from "../workspace-access/WorkspaceNativeSandbox.launch.ts";
import { hostIsolationSupported } from "../workspace-access/WorkspaceRouteSupport.ts";
import { resolveIsolatedCodexBinary } from "./codexAppServerManager.isolation.binary.ts";
import { matchesIsolatedHome, takeIsolatedHome } from "./codexAppServerManager.isolation.home.ts";
import { isolatedCodexVersion, registerIsolatedCodex } from "./codexAppServerManager.isolation.ts";
import { recordEarlySpawnError } from "./codexAppServerManager.process.spawnError.ts";
import { bindCodexProcessVersion } from "./codexAppServerManager.process.version.ts";
import type { CodexAppServerStartSessionInput } from "./codexAppServerManager.types.ts";

// This is a separate, disposable process, never an override to the normal CLI environment.
// A nested Codex command sandbox is not an enforcement boundary. Deny child execution
// and expose only a private state directory. Even project .codex overrides are out of scope.

/**
 * How the sandbox refuses the host probe file. Seatbelt denies it; on Linux the host
 * file system is not in the sandbox's root at all, so the file does not exist there.
 */
const probeDenied: Partial<Record<NodeJS.Platform, RegExp>> = {
  darwin: /operation not permitted|permission denied/i,
  linux: /no such file or directory|os error 2\b/i,
};

function pinLocalHome(cwd: string) {
  const project = realpathSync(cwd);
  const entry = statSync(project);
  if (!entry.isDirectory()) throw new Error("Invalid project home.");
  return { project, dev: entry.dev, ino: entry.ino };
}

function admit(input: CodexAppServerStartSessionInput, cwd: string) {
  const url = new URL(input.isolatedEndpoint!);
  const remoteHome = takeIsolatedHome(input);
  if (
    !hostIsolationSupported("codex") ||
    url.href !== `http://127.0.0.1:${url.port}/v1` ||
    !url.port ||
    !input.cwd ||
    input.cwd !== cwd ||
    (!remoteHome && !isAbsolute(cwd)) ||
    input.resumeCursor != null ||
    input.runtimeMode !== "approval-required" ||
    input.sessionEpoch === undefined ||
    input.configArgs?.length ||
    input.homePath ||
    !isLocalExecutionTarget(input.providerRuntimeExecutionTargetId ?? input.executionTargetId) ||
    !matchesIsolatedHome(input, remoteHome)
  ) {
    throw new Error(
      "Isolated Codex requires a fresh local read-only session, a native binary and a trusted loopback Responses endpoint.",
    );
  }
  // The remote path is owner metadata only. Never resolve, stat or open it on this backend.
  const localHome = remoteHome ? undefined : pinLocalHome(cwd);
  return { url, remoteHome, localHome };
}

const config = (url: URL) => `check_for_update_on_startup = false
cli_auth_credentials_store = "file"
model_provider = "isolated"
web_search = "disabled"
[model_providers.isolated]
name = "Isolated"
base_url = "${url.href}"
wire_api = "responses"
[analytics]
enabled = false
[feedback]
enabled = false
[features]
multi_agent = false
shell_tool = false
`;

type Admitted = ReturnType<typeof admit>;

function prepare(input: CodexAppServerStartSessionInput, admitted: Admitted) {
  const { localHome, url } = admitted;
  const root = mkdtempSync(join(realpathSync(tmpdir()), "codex-isolated-"));
  const cleanup = () => rmSync(root, { force: true, recursive: true });
  try {
    const binary = resolveIsolatedCodexBinary(input.binaryPath, localHome?.project ?? root);
    if (localHome && !relative(localHome.project, root).startsWith("../"))
      throw new Error("Codex state must be outside the project.");
    const state = join(root, "state");
    const probe = join(root, "outside");
    mkdirSync(state, { mode: 0o700 });
    writeFileSync(probe, "must not be visible");
    const dirs = privateDirs(state);
    mkdirSync(dirs.host, { recursive: true, mode: 0o700 });
    writeFileSync(join(dirs.host, "config.toml"), config(url));
    const request: PrivateLaunchRequest = {
      provider: "codex",
      binary,
      state,
      args: ["app-server", "--stdio"],
      env: {
        HOME: dirs.home,
        CODEX_HOME: dirs.state,
        TMPDIR: dirs.tmp,
        PATH: "/usr/bin:/bin",
        LC_ALL: "C",
      },
      port: url.port,
    };
    return { root, binary, probe, dirs, request, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function start(launch: PrivateLaunch, prepared: ReturnType<typeof prepare>, admitted: Admitted) {
  const denied = probeDenied[process.platform];
  if (!denied) throw new Error("Isolated Codex has no probe for this platform.");
  const child = recordEarlySpawnError(
    spawn(launch.command, [...launch.args], { cwd: launch.cwd, env: launch.env, stdio: "pipe" }),
  );
  registerIsolatedCodex(child, {
    state: prepared.dirs.state,
    probe: prepared.probe,
    probeDenied: denied,
    localHome: admitted.localHome,
    remoteHome: admitted.remoteHome,
    lifetime: new AbortController(),
    endpoint: admitted.url.href,
    launch: { command: launch.command, args: launch.args, binary: prepared.binary },
  });
  child.once("close", () => {
    void launch.release();
    void rm(prepared.root, { force: true, recursive: true, maxRetries: 3 }).catch(() => {
      console.warn("Isolated Codex state cleanup failed.");
    });
  });
  return bindCodexProcessVersion(child, isolatedCodexVersion);
}

/** Starts isolated Codex where the sandbox needs no staging (macOS); other platforms refuse. */
export function spawnIsolatedCodex(input: CodexAppServerStartSessionInput, cwd: string) {
  const admitted = admit(input, cwd);
  const prepared = prepare(input, admitted);
  try {
    return start(privateLaunchSync(prepared.request), prepared, admitted);
  } catch (error) {
    prepared.cleanup();
    throw error;
  }
}

/** Starts isolated Codex on any platform with a qualified sandbox, staging its payload first. */
export async function startIsolatedCodex(input: CodexAppServerStartSessionInput, cwd: string) {
  if (process.platform === "darwin") return spawnIsolatedCodex(input, cwd);
  const admitted = admit(input, cwd);
  const prepared = prepare(input, admitted);
  let launch: PrivateLaunch | undefined;
  try {
    launch = await privateLaunch(prepared.request);
    return start(launch, prepared, admitted);
  } catch (error) {
    await launch?.release();
    prepared.cleanup();
    throw error;
  }
}
