import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import * as Effect from "effect/Effect";

import type { DirectSshHookPolicy } from "./sshOwnerProductionTerminalHooks.policy.ts";
import type { RemoteAgentOwnerStore } from "../remote-agent/remoteAgentOwners.ts";
import type { RemoteAgentRuntime } from "../remote-agent/remoteAgentRuntime.ts";
import type { DirectSshTerminalCwdOwner } from "../terminal/Layers/Manager.cwd.owner.ts";
import {
  PtySpawnError,
  type PtyAdapterShape,
  type PtySpawnInput,
} from "../terminal/Services/PTY.ts";
import {
  isProductionDirectSshTarget,
  makeSshOwnerProductionTerminal,
} from "./sshOwnerProductionTerminal.ts";
import {
  sshOwnerProductionRecentlyLost,
  type SshOwnerProductionRegistration,
  type SshOwnerTerminalRegistration,
} from "./sshOwnerProductionRegistry.ts";
import { OWNER_REATTACH_WAIT_MS } from "./sshOwnerProductionRetry.ts";

/**
 * The production terminal composition is built from the live owner's own
 * artifact, so durable lease rows name the native owner that holds them. The
 * owner may open after the terminal manager starts; until then, and after its
 * death once no respawn is under way, direct SSH spawns refuse typed and nothing
 * routes to legacy SSH. During a respawn new panes wait for the next owner.
 *
 * @module sshOwnerProductionTerminal.lazy
 */

export interface LazyProductionTerminalOptions {
  readonly helperEnabled?: (target: string) => boolean;
  readonly hookPolicy?: DirectSshHookPolicy;
  readonly read: () => SshOwnerTerminalRegistration | undefined;
  readonly hookRead?: () => SshOwnerProductionRegistration | undefined;
  readonly owners: () => RemoteAgentOwnerStore;
  readonly targets: () => Promise<ReadonlyArray<string>>;
  readonly shellFor?: (input: PtySpawnInput) => string | undefined;
}

/**
 * The native owner has no supervisor socket, state root or log: these three fields only
 * fill the durable runtime format. A fixed short root keeps them valid wherever bigbud
 * is installed. Deriving them from the install directory failed every SSH terminal when
 * the app ran from a long path (the 107-byte Unix socket limit).
 */
const NATIVE_OWNER_RUNTIME_ROOT = "/bigbud-production-ssh-owner";

/** Native-owner metadata in the local host's durable runtime format. */
export function productionTerminalRuntime(artifactPath: string): RemoteAgentRuntime {
  const sha256 = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
  const root = NATIVE_OWNER_RUNTIME_ROOT;
  return {
    generation: "production-ssh-owner",
    version: "1.0.0",
    sha256,
    buildDigest: sha256,
    // The local terminal route reuses the legacy storage triple discriminator only.
    targetTriple:
      process.arch === "arm64" ? "aarch64-unknown-linux-musl" : "x86_64-unknown-linux-musl",
    origin: "legacy-external",
    binaryPath: artifactPath,
    statePath: root,
    socketPath: `${root}/supervisor.sock`,
    logPath: `${root}/supervisor.log`,
  };
}

export function makeLazySshOwnerProductionTerminal(options: LazyProductionTerminalOptions) {
  const { hookRead, ...terminalOptions } = options;
  let built:
    | { artifactPath: string; value: ReturnType<typeof makeSshOwnerProductionTerminal> }
    | undefined;
  const current = () => {
    const artifactPath = options.read()?.handle.artifactPath;
    // While a lost owner is respawned (same artifact), the built composition stays in use:
    // a new pane waits there for the next owner instead of being refused at once.
    if (!artifactPath)
      return sshOwnerProductionRecentlyLost(OWNER_REATTACH_WAIT_MS) ? built?.value : undefined;
    if (built?.artifactPath !== artifactPath) {
      built = {
        artifactPath,
        value: makeSshOwnerProductionTerminal({
          ...terminalOptions,
          ...(hookRead ? { hookRead } : {}),
          runtime: productionTerminalRuntime(artifactPath),
        }),
      };
    }
    return built.value;
  };
  const unavailable = () =>
    Effect.fail(
      new PtySpawnError({
        adapter: "native-ssh-owner",
        message: "bigbud's SSH connection service is not running, so no terminal was started.",
      }),
    );

  function wrapPtyAdapter(original: PtyAdapterShape): PtyAdapterShape {
    // One wrapper per built composition, so each registers its own quit closer.
    const wrappers = new WeakMap<object, PtyAdapterShape>();
    const wrapped = () => {
      const composition = current();
      if (!composition) return undefined;
      const existing = wrappers.get(composition);
      if (existing) return existing;
      const next = composition.wrapPtyAdapter(original);
      wrappers.set(composition, next);
      return next;
    };
    return {
      ...original,
      ownedRuntimeForTarget: (id) =>
        isProductionDirectSshTarget(id)
          ? wrapped()?.ownedRuntimeForTarget?.(id)
          : original.ownedRuntimeForTarget?.(id),
      spawn: (input) => {
        if (!isProductionDirectSshTarget(input.executionTargetId)) return original.spawn(input);
        const next = wrapped();
        return next ? next.spawn(input) : unavailable();
      },
    };
  }

  const cwdOwner: DirectSshTerminalCwdOwner = {
    probeCwd: (input, signal) => {
      const composition = current();
      if (!composition)
        return Promise.reject(new Error("bigbud's SSH connection service is not running."));
      return composition.cwdOwner.probeCwd(input, signal);
    },
  };

  return { wrapPtyAdapter, cwdOwner };
}
