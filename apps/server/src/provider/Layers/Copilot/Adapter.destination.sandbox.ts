import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import {
  type PrivateLaunch,
  pinPrivateExecutable,
  privateDirs,
  privateLaunch,
} from "../../../workspace-access/WorkspaceNativeSandbox.launch.ts";
import { hostIsolationSupported } from "../../../workspace-access/WorkspaceRouteSupport.ts";
import { resolveCommandPath } from "../../../utils/commandPath.ts";
import { loadCopilotSdk } from "./copilotSdk.lazy.ts";
import {
  copilotLinuxEnv,
  isolatedCopilotProtocolVersion,
  isolatedCopilotQualified,
  isolatedCopilotVersion,
  prepareCopilotPayload,
} from "./Adapter.destination.linux.ts";

// Neither the bundled runtime nor an SDK-selected fallback is eligible. The
// executable is checked again for each private one-message process.
export async function resolveIsolatedCopilot(binaryPath: string, project: string) {
  const executable = resolveCommandPath(binaryPath);
  if (
    !hostIsolationSupported("copilot") ||
    !executable ||
    !isAbsolute(executable) ||
    !isAbsolute(project)
  ) {
    throw new Error("Isolated Copilot requires a native executable and a qualified sandbox.");
  }
  const canonicalProject = await realpath(project);
  const binary = pinPrivateExecutable(executable, canonicalProject);
  if (
    !binary ||
    !relative(canonicalProject, binary).startsWith("../") ||
    binary.includes("/node_modules/")
  ) {
    throw new Error("Refused an untrusted, project or bundled Copilot executable.");
  }
  return binary;
}

export async function openPrivateCopilot(binaryPath: string, project: string, endpoint: string) {
  const { port } = new URL(endpoint);
  if (!port || endpoint !== `http://127.0.0.1:${port}/v1`)
    throw new Error("Expected a trusted loopback Copilot completions endpoint.");
  // Fails closed before any launch until the pinned version is requalified.
  if (!isolatedCopilotQualified()) throw new Error("Unqualified Copilot CLI or protocol version.");
  const binary = await resolveIsolatedCopilot(binaryPath, project);
  const { CopilotClient, RuntimeConnection } = await loadCopilotSdk();
  const state = await mkdtemp(join(await realpath(tmpdir()), "copilot-isolated-"));
  const dirs = privateDirs(state);
  const linux = process.platform === "linux";
  const env = {
    HOME: dirs.home,
    TMPDIR: dirs.tmp,
    COPILOT_HOME: dirs.state,
    XDG_CONFIG_HOME: dirs.state,
    XDG_CACHE_HOME: dirs.state,
    PATH: "/usr/bin:/bin",
    COPILOT_DISABLE_AUTO_UPDATE: "1",
    LANG: "en_US.UTF-8",
    ...(linux ? copilotLinuxEnv : {}),
  };
  let launch: PrivateLaunch | undefined;
  let client: InstanceType<typeof CopilotClient> | undefined;
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      try {
        await client?.forceStop();
      } finally {
        await launch?.release();
        await rm(state, { recursive: true, force: true, maxRetries: 3 });
      }
    })());
  try {
    launch = await privateLaunch({
      provider: "copilot",
      binary,
      state,
      args: [
        "--disable-builtin-mcps",
        "--no-remote",
        "--no-remote-export",
        "--no-custom-instructions",
        "--no-bash-env",
        "--no-ask-user",
      ],
      env,
      port,
      ...(linux ? { prepare: prepareCopilotPayload } : {}),
    });
    client = new CopilotClient({
      mode: "empty",
      runtime: RuntimeConnection.forSpawnedStdio({
        path: launch.command,
        args: [...launch.args],
        env: launch.env,
        workingDirectory: launch.cwd,
        baseDirectory: state,
      }),
      github: { useLoggedInUser: false },
      observability: { logLevel: "error" },
    });
    await client.start();
    const status = await client.getStatus();
    if (
      status.version !== isolatedCopilotVersion ||
      status.protocolVersion !== isolatedCopilotProtocolVersion
    )
      throw new Error("Unqualified Copilot CLI or protocol version.");
    // `state` is the working folder as the CLI itself sees it.
    return { client, state: dirs.state, binary, close };
  } catch (cause) {
    await close();
    throw cause;
  }
}
