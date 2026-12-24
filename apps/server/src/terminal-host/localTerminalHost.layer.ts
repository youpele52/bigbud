import { existsSync, realpathSync } from "node:fs";
import { Effect, Layer } from "effect";

import { RemoteAgentRuntimeOwners } from "../persistence/Layers/RemoteAgentRuntimeBindings.service.ts";
import { RemoteAgentRuntimeOwnersLive } from "../persistence/Layers/RemoteAgentRuntimeBindings.ts";
import { ServerConfig } from "../startup/config.ts";
import { PtyAdapter, type PtyAdapterShape } from "../terminal/Services/PTY.ts";
import { makeLocalTerminalHostPtyAdapter } from "./localTerminalHost.adapter.ts";
import {
  collectLocalTerminalHostRuntimes,
  resolveLocalTerminalHostSource,
  stageLocalTerminalHostBinary,
  verifyStagedLocalTerminalHostBinary,
} from "./localTerminalHost.binary.ts";
import { makeLocalTerminalHostController } from "./localTerminalHost.host.ts";
import {
  launchLocalTerminalHost,
  prepareLocalTerminalHostGeneration,
} from "./localTerminalHost.launch.ts";
import { localTerminalHostGenerationHasOwners } from "./localTerminalHost.owners.ts";
import {
  LOCAL_TERMINAL_HOST_REQUIRED_CAPABILITIES,
  localTerminalHostPaths,
  resolveLocalTerminalHostMode,
  type LocalTerminalHostMode,
} from "./localTerminalHost.paths.ts";
import { latchTerminalHostPreference } from "./localTerminalHost.preference.ts";
import { probeLocalTerminalHost } from "./localTerminalHost.probe.ts";
import { makeLocalTerminalHostProcesses } from "./localTerminalHost.process.ts";
import { makeLocalTerminalHostRegistry } from "./localTerminalHost.registry.ts";
import {
  localTerminalHostUpgradeEnabled,
  upgradeLocalTerminalHost,
} from "./localTerminalHost.upgrade.ts";

/**
 * Whether the local terminal host participates at all. Enabled mode always does. Adopt-only (the
 * kill switch, and the default before Q1) participates only when a host root already exists, so
 * a user who never set the flag gets exactly the in-process behavior. Windows requires a second, explicit preview flag.
 */
export function localTerminalHostSelection(input: {
  readonly stateDir: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly rootExists?: (root: string) => boolean;
  /** Overrides the saved Settings preference (tests); defaults to the value latched at startup. */
  readonly preferenceEnabled?: boolean;
}): LocalTerminalHostMode | undefined {
  const windows = (input.platform ?? process.platform) === "win32";
  const environment = input.environment ?? process.env;
  if (windows && environment.BIGBUD_WINDOWS_TERMINAL_HOST_PREVIEW !== "1") return undefined;
  const mode = resolveLocalTerminalHostMode(
    environment,
    windows ? false : undefined,
    input.preferenceEnabled ?? latchTerminalHostPreference(input.stateDir),
  );
  if (mode === "enabled") return mode;
  // With the preview authorized, turning off new launches must not abandon live panes.
  const { root } = localTerminalHostPaths(input.stateDir);
  return (input.rootExists ?? existsSync)(root) ? mode : undefined;
}

/** Resolve once before deriving pipe names. Rust only accepts a canonical local drive. */
function terminalHostStateDir(stateDir: string): string | undefined {
  if (process.platform !== "win32") return stateDir;
  try {
    const canonical = realpathSync.native(stateDir);
    return /^[a-z]:\\/i.test(canonical) ? canonical : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `LocalTerminalHostPtyLive` wraps the in-process adapter (`PtyAdapter` from `fallback`).
 * Construction never launches a host; adoption runs in the background and a host starts only
 * when the first new local terminal needs one.
 */
export const makeLocalTerminalHostPtyLive = <E, R>(
  mode: LocalTerminalHostMode,
  fallback: Layer.Layer<PtyAdapter, E, R>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const inProcess = yield* PtyAdapter;
      const owners = yield* RemoteAgentRuntimeOwners;
      const services = yield* Effect.context<never>();
      const log = (message: string, detail?: Record<string, unknown>) =>
        Effect.runForkWith(services)(
          Effect.logWarning(message, detail ?? {}).pipe(
            Effect.annotateLogs({ component: "local-terminal-host" }),
          ),
        );
      const stateDir = terminalHostStateDir(config.stateDir);
      if (!stateDir) {
        log("Windows terminal host state is unavailable; using in-process terminals.");
        return Layer.succeed(PtyAdapter, inProcess);
      }
      const paths = localTerminalHostPaths(stateDir);
      const processes = makeLocalTerminalHostProcesses();
      const controller = makeLocalTerminalHostController({
        mode,
        paths,
        registry: makeLocalTerminalHostRegistry(paths, (cause) =>
          log("hosts.json is unreadable; host PIDs are treated as unverifiable.", {
            cause: String(cause),
          }),
        ),
        processes,
        requiredCapabilities: LOCAL_TERMINAL_HOST_REQUIRED_CAPABILITIES,
        generationHasOwners: (connectionId, epoch) =>
          localTerminalHostGenerationHasOwners(owners, connectionId, epoch),
        log,
        stage: async () => stageLocalTerminalHostBinary(paths, resolveLocalTerminalHostSource()),
        verifyStaged: (staged) => verifyStagedLocalTerminalHostBinary(paths, staged),
        collectRuntimes: (keep) => collectLocalTerminalHostRuntimes(paths, keep),
        probe: (generation, proxyBinary) => probeLocalTerminalHost({ generation, proxyBinary }),
        prepareGeneration: (generation) =>
          prepareLocalTerminalHostGeneration(paths.root, generation),
        launch: (input) => launchLocalTerminalHost(input),
        ...(localTerminalHostUpgradeEnabled()
          ? { upgrade: (input) => upgradeLocalTerminalHost(input) }
          : {}),
      });
      const local = yield* Effect.acquireRelease(
        Effect.sync(() =>
          makeLocalTerminalHostPtyAdapter({
            controller,
            owners,
            fallback: inProcess,
            stateDir,
            log,
          }),
        ),
        (local) => Effect.sync(local.close),
      );
      void controller.ready().catch((cause: unknown) => {
        log("Local terminal host adoption did not complete; new terminals run in-process.", {
          cause: String(cause),
        });
      });
      return Layer.succeed(PtyAdapter, local.adapter satisfies PtyAdapterShape);
    }),
  ).pipe(Layer.provide(fallback), Layer.provide(RemoteAgentRuntimeOwnersLive));
