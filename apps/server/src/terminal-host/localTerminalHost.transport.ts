import { createHash } from "node:crypto";
import { win32 } from "node:path";

import { findWorkspaceAgentTarget } from "../../../../scripts/lib/workspace-agent-target.ts";
import {
  RemoteAgentConnection,
  RemoteAgentConnectionError,
  type RemoteAgentLocalProcessInput,
} from "../remote-agent/remoteAgentConnection.ts";
import type {
  RemoteAgentConnectionPoolFactory,
  RemoteAgentRuntimeBinding,
} from "../remote-agent/remoteAgentConnectionPool.ts";
import type { RemoteAgentHello } from "../remote-agent/remoteAgentProtocol.ts";
import { TERMINAL_HOST_UPGRADE_CAPABILITY } from "../remote-agent/remoteAgentProtocol.terminalHost.ts";
import {
  validateRemoteAgentRuntime,
  type RemoteAgentRuntime,
} from "../remote-agent/remoteAgentRuntime.ts";
import { localTerminalHostEnvironment } from "./localTerminalHost.launch.ts";
import {
  LOCAL_TERMINAL_HOST_TARGET_ID,
  isWindowsTerminalHostPipe,
  localTerminalHostGenerationPaths,
  parseLocalTerminalHostGeneration,
  type LocalTerminalHostGenerationPaths,
} from "./localTerminalHost.paths.ts";

export const LOCAL_TERMINAL_HOST_PROXY_PATH = "/usr/local/bin:/usr/bin:/bin";

/**
 * The host's hello. Protocol 1.9 hosts fill `processId`/`processStartTimeMs` (R4/R5), which name
 * the PID to verify; an older host omits them and the registry falls back to its own record plus
 * `LC_ALL=C ps -o lstart=` verification.
 */
export type LocalTerminalHostHello = RemoteAgentHello;

const POOL_TRIPLES: Readonly<Record<string, RemoteAgentRuntime["targetTriple"]>> = {
  aarch64: "aarch64-unknown-linux-musl",
  x86_64: "x86_64-unknown-linux-musl",
};

/**
 * The durable owner store and pool validate every binding with the remote-agent runtime rules
 * (Linux triple, `linux` hello OS). This adapter presents a local host through that shape:
 * `origin: "legacy-external"` (no managed path layout), a Linux triple naming only the
 * architecture, and a deterministic identity hash derived from the host's own version and build.
 * The real OS and architecture are checked in `adaptLocalTerminalHostConnection` instead.
 */
export function localTerminalHostRuntime(input: {
  readonly generation: LocalTerminalHostGenerationPaths;
  readonly agentVersion: string;
  readonly buildDigest: string;
  readonly architecture: string;
  readonly binaryPath: string;
}): RemoteAgentRuntime {
  const targetTriple = POOL_TRIPLES[input.architecture];
  if (!targetTriple)
    throw new Error(`Unsupported terminal host architecture ${input.architecture}.`);
  // Windows paths are not POSIX runtime descriptors. Persist a stable, opaque identity only;
  // the actual proxy state directory is rebuilt from the server root, never from owner data.
  const virtual = isWindowsTerminalHostPipe(input.generation.socketPath)
    ? `/win/${input.generation.socketPath.slice(-64)}`
    : undefined;
  return validateRemoteAgentRuntime({
    generation: input.generation.name,
    version: input.agentVersion,
    sha256: createHash("sha256")
      .update(`${LOCAL_TERMINAL_HOST_TARGET_ID}\0${input.agentVersion}\0${input.buildDigest}`)
      .digest("hex"),
    buildDigest: input.buildDigest,
    targetTriple,
    binaryPath: virtual ? `${virtual}/agent.exe` : input.binaryPath,
    statePath: virtual ?? input.generation.statePath,
    socketPath: virtual ? `${virtual}/supervisor.sock` : input.generation.socketPath,
    logPath: virtual ? `${virtual}/host.log` : input.generation.logPath,
    origin: "legacy-external",
  });
}

/** The pool binding comes from the hello: digest and epoch of the host actually running. */
export function localTerminalHostBinding(
  generation: LocalTerminalHostGenerationPaths,
  hello: Pick<RemoteAgentHello, "agentVersion" | "buildDigest" | "architecture" | "agentEpoch">,
  binaryPath: string,
): RemoteAgentRuntimeBinding {
  return {
    connectionId: generation.name,
    expectedEpoch: hello.agentEpoch,
    runtime: localTerminalHostRuntime({
      generation,
      agentVersion: hello.agentVersion,
      buildDigest: hello.buildDigest,
      architecture: hello.architecture,
      binaryPath,
    }),
  };
}

/** Rejects a hello from another platform, then presents it in the pool's Linux shape. */
export function normalizeLocalTerminalHostHello(
  hello: RemoteAgentHello,
  platform: NodeJS.Platform = process.platform,
  architecture: string = process.arch,
): RemoteAgentHello {
  const target = findWorkspaceAgentTarget(platform, architecture);
  if (!target || hello.os !== target.rustOs || hello.architecture !== target.rustArch)
    throw new RemoteAgentConnectionError(
      "Local terminal host platform differs from this backend.",
      "IDENTITY_MISMATCH",
    );
  return { ...hello, os: "linux" };
}

const runningBuilds = new WeakMap<RemoteAgentConnection, string>();

/** The build a connected host runs now; its binding names the one it was launched with. */
export const localTerminalHostRunningBuild = (
  connection: RemoteAgentConnection,
): string | undefined => runningBuilds.get(connection);

/**
 * An in-place upgrade changes a host's build while its epoch, process and terminals stay. Such a
 * host is still the one its binding names. Any other build change is a different host.
 */
function helloAsBound(
  hello: RemoteAgentHello,
  binding: RemoteAgentRuntimeBinding | undefined,
): RemoteAgentHello {
  if (
    !binding ||
    hello.agentEpoch !== binding.expectedEpoch ||
    !hello.capabilities.some(
      (capability) =>
        capability.name === TERMINAL_HOST_UPGRADE_CAPABILITY && capability.major === 1,
    )
  )
    return hello;
  const { version: agentVersion, buildDigest } = binding.runtime;
  return { ...hello, agentVersion, buildDigest };
}

/** Forwards every member to the real connection; only `handshake` is normalized. */
export function adaptLocalTerminalHostConnection(
  connection: RemoteAgentConnection,
  platform: NodeJS.Platform = process.platform,
  architecture: string = process.arch,
  binding?: RemoteAgentRuntimeBinding,
): RemoteAgentConnection {
  const adapted: RemoteAgentConnection = new Proxy(connection, {
    get(target, property) {
      if (property === "handshake")
        return async (...args: Parameters<RemoteAgentConnection["handshake"]>) => {
          const hello = await target.handshake(...args);
          runningBuilds.set(adapted, hello.buildDigest);
          return helloAsBound(
            normalizeLocalTerminalHostHello(hello, platform, architecture),
            binding,
          );
        };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return adapted;
}

export type LocalTerminalHostConnect = (
  input: RemoteAgentLocalProcessInput,
) => RemoteAgentConnection;

/** `--proxy` is a pure byte forwarder, so the currently staged binary reaches any generation. */
export function connectLocalTerminalHostProxy(
  proxyBinary: string,
  statePath: string,
  connect: LocalTerminalHostConnect = RemoteAgentConnection.local,
  platform: NodeJS.Platform = process.platform,
): RemoteAgentConnection {
  return connect({
    binaryPath: proxyBinary,
    mode: "proxy",
    env:
      platform === "win32"
        ? localTerminalHostEnvironment(process.env, statePath, platform)
        : {
            BIGBUD_AGENT_STATE_DIR: statePath,
            PATH: LOCAL_TERMINAL_HOST_PROXY_PATH,
            LANG: "C.UTF-8",
          },
  });
}

export interface LocalTerminalHostTransportOptions {
  readonly stateDir?: string;
  readonly resolveBinding: () => Promise<RemoteAgentRuntimeBinding | undefined>;
  readonly proxyBinary: (generation?: number) => Promise<string>;
  /** Runs before every dial; refuses symlinked, foreign or group-accessible sockets. */
  readonly assertSocket: (socketPath: string) => Promise<void>;
  readonly connect?: LocalTerminalHostConnect;
  readonly platform?: NodeJS.Platform;
  readonly architecture?: string;
}

/** Dedicated factory for target `local-terminal-host`; each generation binding dials its own socket. */
export function makeLocalTerminalHostTransportFactory(
  options: LocalTerminalHostTransportOptions,
): RemoteAgentConnectionPoolFactory {
  const assertTarget = (target: string) => {
    if (target !== LOCAL_TERMINAL_HOST_TARGET_ID)
      throw new Error("The local terminal host transport cannot address another target.");
  };
  return {
    resolveBinding: async (target) => {
      assertTarget(target);
      return options.resolveBinding();
    },
    create: async (target, binding) => {
      assertTarget(target);
      if (!binding?.expectedEpoch)
        throw new Error("A local terminal host connection requires a generation binding.");
      // Owner rows bind `{ runtime, expectedEpoch }`; the runtime's generation is the connection
      // id by construction (F2), so an explicit connection id must agree with it.
      if (binding.connectionId !== undefined && binding.connectionId !== binding.runtime.generation)
        throw new Error("A local terminal host binding names another generation.");
      let { statePath, socketPath } = binding.runtime;
      let windowsGeneration: number | undefined;
      if ((options.platform ?? process.platform) === "win32") {
        const number = parseLocalTerminalHostGeneration(binding.runtime.generation);
        if (!number || !options.stateDir)
          throw new Error("Missing Windows terminal host generation.");
        const generation = localTerminalHostGenerationPaths(
          win32.join(options.stateDir, "terminal-host"),
          number,
          "win32",
        );
        if (
          statePath !== `/win/${generation.socketPath.slice(-64)}` ||
          socketPath !== `${statePath}/supervisor.sock`
        )
          throw new Error("Windows terminal host binding differs from the server state directory.");
        windowsGeneration = number;
        ({ statePath, socketPath } = generation);
      }
      await options.assertSocket(socketPath);
      const connection = connectLocalTerminalHostProxy(
        windowsGeneration
          ? await options.proxyBinary(windowsGeneration)
          : await options.proxyBinary(),
        statePath,
        options.connect,
        options.platform,
      );
      return adaptLocalTerminalHostConnection(
        connection,
        options.platform,
        options.architecture,
        binding,
      );
    },
  };
}
