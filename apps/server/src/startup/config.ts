/**
 * ServerConfig - Runtime configuration services.
 *
 * Defines process-level server configuration and networking helpers used by
 * startup and runtime layers.
 *
 * @module ServerConfig
 */
import { Effect, FileSystem, Layer, LogLevel, Path, Schema, ServiceMap } from "effect";
import { ownershipStateDir } from "@bigbud/shared/backendOwnership.paths";

import type { DesktopBackendStartReason } from "@bigbud/contracts/server/desktopLifecycleHint.ts";

import type { RemoteMobileConfiguration } from "./config.remoteMobile.ts";
import type { TerminalShellInstallEvidence } from "./config.terminalShells.ts";

import type { TraceMode } from "../observability/TracePolicy.ts";

export { DEFAULT_SERVER_PORT as DEFAULT_PORT } from "@bigbud/shared/DevPorts";

export const RuntimeMode = Schema.Literals(["web", "desktop", "remote"]);
export type RuntimeMode = typeof RuntimeMode.Type;

/**
 * ServerDerivedPaths - Derived paths from the base directory.
 */
export interface ServerDerivedPaths {
  readonly stateDir: string;
  readonly dbPath: string;
  readonly keybindingsConfigPath: string;
  readonly settingsPath: string;
  readonly notesDir: string;
  readonly kanbanDir: string;
  readonly worktreesDir: string;
  readonly attachmentsDir: string;
  readonly logsDir: string;
  readonly serverLogPath: string;
  readonly serverTracePath: string;
  readonly providerLogsDir: string;
  readonly providerEventLogPath: string;
  readonly terminalLogsDir: string;
  readonly anonymousIdPath: string;
}

/**
 * ServerConfigShape - Process/runtime configuration required by the server.
 */
export interface ServerConfigShape extends ServerDerivedPaths {
  readonly logLevel: LogLevel.LogLevel;
  readonly traceMinLevel: LogLevel.LogLevel;
  readonly traceTimingEnabled: boolean;
  readonly traceBatchWindowMs: number;
  readonly traceMaxBytes: number;
  readonly traceMaxFiles: number;
  readonly traceMode?: TraceMode;
  readonly traceDiagnosticTtlMs?: number;
  readonly otlpTracesUrl: string | undefined;
  readonly otlpMetricsUrl: string | undefined;
  readonly otlpExportIntervalMs: number;
  readonly otlpServiceName: string;
  readonly mode: RuntimeMode;
  readonly port: number;
  /** Owner-only client endpoint for the Linux remote composition. */
  readonly remoteSocketPath?: string;
  /** Explicit optional Rust mobile gateway upstream configuration. */
  readonly remoteMobile?: RemoteMobileConfiguration;
  /**
   * Agent binary the host already verified (the remote account service's pinned Rust agent).
   * Local workspace helpers such as resource cleanup prefer it over packaged or repository builds.
   */
  readonly workspaceAgentBinaryPath?: string;
  readonly host: string | undefined;
  readonly cwd: string;
  readonly baseDir: string;
  readonly staticDir: string | undefined;
  readonly mobileWebStaticDir: string | undefined;
  readonly devUrl: URL | undefined;
  readonly noBrowser: boolean;
  readonly authToken: string | undefined;
  readonly autoBootstrapProjectFromCwd: boolean;
  readonly logWebSocketEvents: boolean;
  /** Why Electron main started this backend; absent on ordinary starts. */
  readonly desktopStartReason?: DesktopBackendStartReason;
  /** Child fd of Electron main's lifecycle hint pipe, when a desktop bootstrap envelope came. */
  readonly desktopLifecycleHintFd?: number;
  readonly desktopOwnershipHandoff?: boolean;
  /** Private inherited stdio channel to the locally owned Electron main process. */
  readonly desktopCleanupFd?: number;
  /** Private inherited Cua recovery pipe to Electron main; desktop-only, never passed on. */
  readonly desktopCuaRecoveryFd?: number;
  /** Fresh desktop-main HMAC key delivered only through the fd-3 bootstrap envelope. */
  readonly transferGrantKey?: string;
  /** Evidence captured before startup creates any directories; absence is uncertainty. */
  readonly terminalShellInstallEvidence?: TerminalShellInstallEvidence;
}

export const deriveServerPaths = Effect.fn(function* (
  baseDir: ServerConfigShape["baseDir"],
  devUrl: ServerConfigShape["devUrl"],
): Effect.fn.Return<ServerDerivedPaths, never, Path.Path> {
  const { join } = yield* Path.Path;
  const stateDir = ownershipStateDir(baseDir, devUrl !== undefined);
  const dbPath = join(stateDir, "state.sqlite");
  const attachmentsDir = join(stateDir, "attachments");
  const logsDir = join(stateDir, "logs");
  const providerLogsDir = join(logsDir, "provider");
  const notesDir = join(stateDir, "notes");
  const kanbanDir = join(stateDir, "kanban");
  return {
    stateDir,
    dbPath,
    keybindingsConfigPath: join(stateDir, "keybindings.json"),
    settingsPath: join(stateDir, "settings.json"),
    notesDir,
    kanbanDir,
    worktreesDir: join(baseDir, "worktrees"),
    attachmentsDir,
    logsDir,
    serverLogPath: join(logsDir, "server.log"),
    serverTracePath: join(logsDir, "server.trace.ndjson"),
    providerLogsDir,
    providerEventLogPath: join(providerLogsDir, "events.log"),
    terminalLogsDir: join(logsDir, "terminals"),
    anonymousIdPath: join(stateDir, "anonymous-id"),
  };
});

export const ensureServerDirectories = Effect.fn(function* (derivedPaths: ServerDerivedPaths) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  yield* Effect.all(
    [
      fs.makeDirectory(derivedPaths.stateDir, { recursive: true }),
      fs.makeDirectory(derivedPaths.logsDir, { recursive: true }),
      fs.makeDirectory(derivedPaths.providerLogsDir, { recursive: true }),
      fs.makeDirectory(derivedPaths.terminalLogsDir, { recursive: true }),
      fs.makeDirectory(derivedPaths.attachmentsDir, { recursive: true }),
      fs.makeDirectory(derivedPaths.notesDir, { recursive: true }),
      fs.makeDirectory(derivedPaths.worktreesDir, { recursive: true }),
      fs.makeDirectory(path.dirname(derivedPaths.keybindingsConfigPath), { recursive: true }),
      fs.makeDirectory(path.dirname(derivedPaths.settingsPath), { recursive: true }),
      fs.makeDirectory(path.dirname(derivedPaths.anonymousIdPath), { recursive: true }),
    ],
    { concurrency: "unbounded" },
  );
});

/**
 * ServerConfig - Service tag for server runtime configuration.
 */
export class ServerConfig extends ServiceMap.Service<ServerConfig, ServerConfigShape>()(
  "t3/config/ServerConfig",
) {
  static readonly layerTest = (cwd: string, baseDirOrPrefix: string | { prefix: string }) =>
    Layer.effect(
      ServerConfig,
      Effect.gen(function* () {
        const devUrl = undefined;

        const fs = yield* FileSystem.FileSystem;
        const baseDir =
          typeof baseDirOrPrefix === "string"
            ? baseDirOrPrefix
            : yield* fs.makeTempDirectoryScoped({ prefix: baseDirOrPrefix.prefix });
        const derivedPaths = yield* deriveServerPaths(baseDir, devUrl);
        yield* ensureServerDirectories(derivedPaths);

        return {
          logLevel: "Error",
          traceMinLevel: "Info",
          traceTimingEnabled: true,
          traceBatchWindowMs: 200,
          traceMaxBytes: 10 * 1024 * 1024,
          traceMaxFiles: 10,
          otlpTracesUrl: undefined,
          otlpMetricsUrl: undefined,
          otlpExportIntervalMs: 10_000,
          otlpServiceName: "t3-server",
          cwd,
          baseDir,
          ...derivedPaths,
          mode: "web",
          autoBootstrapProjectFromCwd: false,
          logWebSocketEvents: false,
          port: 0,
          host: undefined,
          authToken: undefined,
          staticDir: undefined,
          mobileWebStaticDir: undefined,
          devUrl,
          noBrowser: false,
        } satisfies ServerConfigShape;
      }),
    );
}

export const resolveStaticDir = Effect.fn(function* () {
  const { join, resolve } = yield* Path.Path;
  const { exists } = yield* FileSystem.FileSystem;
  const bundledClient = resolve(join(import.meta.dirname, "client"));
  const bundledStat = yield* exists(join(bundledClient, "index.html")).pipe(
    Effect.orElseSucceed(() => false),
  );
  if (bundledStat) {
    return bundledClient;
  }

  const monorepoClient = resolve(join(import.meta.dirname, "../../web/dist"));
  const monorepoStat = yield* exists(join(monorepoClient, "index.html")).pipe(
    Effect.orElseSucceed(() => false),
  );
  if (monorepoStat) {
    return monorepoClient;
  }
  return undefined;
});

export const resolveMobileWebStaticDir = Effect.fn(function* () {
  const { join, resolve } = yield* Path.Path;
  const { exists, readFileString } = yield* FileSystem.FileSystem;
  const candidates = [
    resolve(join(import.meta.dirname, "mobile-web")),
    resolve(join(import.meta.dirname, "../../mobile-web/dist")),
  ];

  for (const candidate of candidates) {
    const indexPath = join(candidate, "index.html");
    const hasIndex = yield* exists(indexPath).pipe(Effect.orElseSucceed(() => false));
    if (!hasIndex) {
      continue;
    }

    const indexHtml = yield* readFileString(indexPath).pipe(Effect.orElseSucceed(() => ""));
    if (!indexHtml.includes('src="/mobile/assets/')) {
      continue;
    }

    return candidate;
  }

  return undefined;
});
