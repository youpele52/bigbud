import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import * as Effect from "effect/Effect";

import { isDirectSshExecutionTarget } from "../remote-agent/remoteAgentTransport.ts";
import type { RemoteAgentOwnerStore } from "../remote-agent/remoteAgentOwners.ts";
import type { RemoteAgentRuntime } from "../remote-agent/remoteAgentRuntime.ts";
import { routeTerminalHelper, withHelperLifecycle } from "../terminal-host/terminalHelper.route.ts";
import { isHelperOwner } from "../terminal-host/terminalHelper.identity.ts";
import { nativeDirectSshBinding } from "../terminal-host/localTerminalHost.directSsh.owner.lifecycle.ts";
import {
  NativeDirectSshTerminalRefusedError,
  type NativeDirectSshTerminalBinding,
  type NativeDirectSshTerminalOwner,
} from "../terminal-host/localTerminalHost.directSsh.owner.port.ts";
import {
  makeNativeDirectSshQuitCloser,
  registerNativeDirectSshQuitCloser,
} from "../terminal-host/localTerminalHost.directSsh.owner.quit.ts";
import { makeNativeDirectSshTerminal } from "../terminal-host/localTerminalHost.directSsh.owner.ts";
import { ownedTerminalOwnerRouteKey } from "../terminal/Layers/OwnedPtyRuntime.owner.ts";
import type { DirectSshTerminalCwdOwner } from "../terminal/Layers/Manager.cwd.owner.ts";
import {
  NativeSshPtyHostLostError,
  PtySpawnError,
  type PtyAdapterShape,
  type PtySpawnInput,
} from "../terminal/Services/PTY.ts";
import { RemoteAgentPtyLimitError } from "../remote-agent/remoteAgentPtyClient.types.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.client.ts";
import type { TargetBinding } from "./sshOwnerClient.client.session.bind.ts";
import type { SshOwnerClientBoundTarget } from "./sshOwnerClient.client.session.types.ts";
import {
  makeSshOwnerClientTerminalAdapter,
  type SshOwnerClientTerminalAdapterClient,
} from "./sshOwnerClient.terminalAdapter.ts";
import {
  sshOwnerProductionRecentlyLost,
  type SshOwnerProductionRegistration,
  type SshOwnerTerminalRegistration,
} from "./sshOwnerProductionRegistry.ts";
import { OWNER_REATTACH_WAIT_MS, withOwnerReattach } from "./sshOwnerProductionRetry.ts";
import { descriptorServesTarget } from "./sshOwnerProductionTargets.ts";
import { makeDirectSshHookRelays } from "./sshOwnerProductionTerminalHooks.ts";
import type { DirectSshHookPolicy } from "./sshOwnerProductionTerminalHooks.policy.ts";

/**
 * W2 T-term production direct-SSH terminals over the live owner.
 *
 * Each pane gets its own adapter bound to its exact target, keyed by the
 * owner's lease, and retired once the owner confirms that lease exited; a
 * retained lease from an earlier backend is recovered attach-only. The quit
 * closer snapshots the live target set at quit time and closes only exact
 * leases. Remote-agent targets never reach this owner (U6: they keep their
 * own keep-running policy). No legacy SSH fallback exists.
 *
 * @module sshOwnerProductionTerminal
 */

type ProductionRead = () => SshOwnerTerminalRegistration | undefined;
type TerminalClient = SshOwnerClientTerminalAdapterClient &
  Pick<
    SshOwnerClientBoundTarget,
    | "probeSshOwnerTerminalCwd"
    | "inspectTerminal"
    | "listTerminalShells"
    | "openTerminalHookRelay"
    | "terminalHookRelayStatus"
    | "closeTerminalHookRelay"
  >;

export interface SshOwnerProductionTerminalOptions {
  readonly helperEnabled?: (target: string) => boolean;
  readonly hookPolicy?: DirectSshHookPolicy;
  readonly read: ProductionRead;
  /** Agent relay operations remain on general owner admission, never fresh-login-only. */
  readonly hookRead?: () => SshOwnerProductionRegistration | undefined;
  readonly owners: () => RemoteAgentOwnerStore;
  /** Production native-owner metadata stored with every durable lease row. */
  readonly runtime: RemoteAgentRuntime;
  /** Every bigbud target id (the project projection); read at quit time. */
  readonly targets: () => Promise<ReadonlyArray<string>>;
  /** U16: the owner-listed `/etc/shells` path for a selected profile. */
  readonly shellFor?: (input: PtySpawnInput) => string | undefined;
}

/** A direct (non-agent) SSH execution target. */
export const isProductionDirectSshTarget = (id: string | undefined): id is string =>
  isDirectSshExecutionTarget(id);

/** The live owner's terminal client for this exact runtime target. */
async function terminalClientOn(
  live: SshOwnerTerminalRegistration,
  targetId: string,
  binding: TargetBinding,
): Promise<TerminalClient> {
  const descriptor = await live.descriptorFor(targetId);
  if (!descriptorServesTarget(descriptor, targetId))
    throw new SshOwnerClientOwnerError("targetMismatch");
  const bound = live.handle.target(descriptor, binding);
  return Object.assign(Object.create(bound) as SshOwnerClientBoundTarget, {
    ownerEpoch: Uint8Array.from(live.handle.ownerEpoch),
  });
}

/** Runs `use` with the live owner's client for this exact runtime target. */
export async function withProductionTerminalOwner<A>(
  read: ProductionRead,
  targetId: string,
  use: (owner: TerminalClient) => Promise<A>,
  signal?: AbortSignal,
  /** Output polls: background work never takes the host's sign-in prompt. */
  background = false,
): Promise<A> {
  const live = read();
  // A missing or dead owner is host loss: the durable lease is kept, never replaced.
  if (!live) throw new NativeSshPtyHostLostError(SSH_HOST_PHRASE);
  try {
    return await use(await terminalClientOn(live, targetId, { signal, background }));
  } catch (cause) {
    if (cause instanceof SshOwnerClientOwnerError && cause.code === "ownerUnavailable")
      throw new NativeSshPtyHostLostError(SSH_HOST_PHRASE);
    throw cause;
  }
}

/**
 * Runs `use` on the live owner for work that holds no lease yet (a new pane's reservation, a
 * folder probe): an owner being respawned (about 1 s) is waited for within the request's
 * deadline, as Files and Git do, instead of being host loss. Work that reached a lost owner
 * and is unsafe to repeat is not repeated (`withOwnerReattach`).
 */
async function withRespawnedOwner<A>(
  read: ProductionRead,
  targetId: string,
  use: (owner: TerminalClient) => Promise<A>,
  signal?: AbortSignal,
): Promise<A> {
  return withOwnerReattach(
    read,
    async (live, dispatches) => use(await terminalClientOn(live, targetId, { signal, dispatches })),
    signal === undefined ? {} : { signal },
  );
}

/**
 * A brand-new pane's reservation; existing panes keep host-loss semantics. A full host is
 * `sshTerminalLimit`, carried as the host-limit refusal the terminal manager turns into the
 * app's terminal-limit dialog (`livePanes`: this host's open panes, for its count). A missing
 * owner after the respawn wait is `sshOwnerUnavailable`. Nothing was started for either.
 */
export async function withNewTerminalOwner<A>(
  read: ProductionRead,
  targetId: string,
  use: (owner: TerminalClient) => Promise<A>,
  signal?: AbortSignal,
  livePanes: () => number = () => 0,
): Promise<A> {
  try {
    return await withRespawnedOwner(read, targetId, use, signal);
  } catch (cause) {
    if (!(cause instanceof SshOwnerClientOwnerError)) throw cause;
    if (cause.code === "terminalLimit") {
      const count = livePanes();
      throw new NativeDirectSshTerminalRefusedError("sshTerminalLimit", cause.message, {
        cause: new RemoteAgentPtyLimitError(cause.message, { limit: count, liveCount: count }),
      });
    }
    if (cause.code === "ownerUnavailable")
      throw new NativeDirectSshTerminalRefusedError("sshOwnerUnavailable", cause.message);
    throw cause;
  }
}

const leaseKey = (binding: NativeDirectSshTerminalBinding) =>
  `${binding.targetId}\0${binding.leaseId}`;

/** One adapter per lease; prepare creates it, a confirmed exit retires it. */
export function makeProductionTerminalPort(read: ProductionRead): NativeDirectSshTerminalOwner & {
  readonly liveLeases: () => number;
} {
  const adapters = new Map<string, NativeDirectSshTerminalOwner>();
  const fresh = (targetId: string, recover: boolean) => {
    // Until its reservation exists, a new pane waits out an owner respawn (`withNewTerminalOwner`).
    const phase: { reserving: boolean; signal?: AbortSignal } = { reserving: !recover };
    const port = makeSshOwnerClientTerminalAdapter(
      {
        withOwner: (use, options) =>
          phase.reserving
            ? withNewTerminalOwner(
                read,
                targetId,
                use,
                phase.signal,
                () => [...adapters.keys()].filter((key) => key.startsWith(`${targetId}\0`)).length,
              )
            : withProductionTerminalOwner(read, targetId, use, undefined, options?.background),
      },
      targetId,
      recover,
    ).port;
    return { port, phase };
  };
  const lookup = (binding: NativeDirectSshTerminalBinding, recover: boolean) => {
    const existing = adapters.get(leaseKey(binding));
    if (existing) return existing;
    // A lease from an earlier backend is adopted attach-only; the owner proves it.
    if (!recover)
      throw new Error("This terminal was not prepared on this SSH connection. Open it again.");
    const adopted = fresh(binding.targetId, true).port;
    adapters.set(leaseKey(binding), adopted);
    return adopted;
  };
  const settle = <S extends { readonly state: string }>(
    binding: NativeDirectSshTerminalBinding,
    status: S,
  ) => {
    if (status.state === "exited") adapters.delete(leaseKey(binding));
    return status;
  };
  return {
    async prepareOpen(input, signal) {
      const { port, phase } = fresh(input.targetId, false);
      phase.signal = signal;
      try {
        const binding = await port.prepareOpen(input, signal);
        adapters.set(leaseKey(binding), port);
        return binding;
      } finally {
        phase.reserving = false;
        delete phase.signal;
      }
    },
    open: async (input, binding, signal) => lookup(binding, false).open(input, binding, signal),
    reattach: async (binding, signal) => lookup(binding, true).reattach(binding, signal),
    status: async (binding, signal) =>
      settle(binding, await lookup(binding, true).status(binding, signal)),
    close: async (binding, signal) =>
      settle(binding, await lookup(binding, true).close(binding, signal)),
    liveLeases: () => adapters.size,
  };
}

export function makeSshOwnerProductionTerminal(options: SshOwnerProductionTerminalOptions) {
  const { read, owners, runtime } = options;
  const port = makeProductionTerminalPort(read);
  // Background: opening a hook relay never takes the host's sign-in prompt.
  const relays = makeDirectSshHookRelays(
    (targetId, use) =>
      withProductionTerminalOwner(options.hookRead ?? read, targetId, use, undefined, true),
    undefined,
    options.hookPolicy,
  );
  const native = makeNativeDirectSshTerminal(
    {
      port,
      owners,
      runtime,
      freshLoginOnly: () => read()?.freshLoginOnly === true,
      authorizeFreshLoginLease: async (route, signal) => {
        const live = read();
        if (!live || live.freshLoginOnly !== true)
          throw new Error("New SSH terminals are unavailable right now. Try again.");
        await live.authorizeFreshLoginLease(route, signal);
      },
      hookRelay: relays.register,
      ...(options.shellFor ? { shellFor: options.shellFor } : {}),
    },
    isProductionDirectSshTarget,
    () => false,
  );
  const inspectFor = (targetId: string) => async (threadId: string, terminalId: string) => {
    const route = await owners().get(ownedTerminalOwnerRouteKey(threadId, terminalId));
    if (!route || route.target !== targetId || route.state === "terminal")
      throw new Error("This pane has no running SSH terminal.");
    if (isHelperOwner(route))
      throw new Error("Running processes cannot be listed for this SSH terminal.");
    const lease = Buffer.from(nativeDirectSshBinding(route).leaseId, "hex");
    const snapshot = await withProductionTerminalOwner(read, targetId, (owner) =>
      owner.inspectTerminal(lease),
    );
    return { shellPid: snapshot.shellPid, processes: snapshot.processes };
  };
  const { lifecycle } = native;
  const helper = {
    owners,
    available: () => {
      const live = read();
      return !!live && !live.freshLoginOnly;
    },
    enabled: options.helperEnabled ?? (() => false),
  };
  const routed = options.helperEnabled ? routeTerminalHelper(helper, native.spawn) : native.spawn;
  const combined = options.helperEnabled ? withHelperLifecycle(helper, lifecycle) : lifecycle;
  const quitCloser = makeNativeDirectSshQuitCloser({
    targets: async () => (await options.targets()).filter(isProductionDirectSshTarget),
    owners,
    lifecycle,
  });
  const refuse = (message: string) =>
    Effect.fail(new PtySpawnError({ adapter: "native-ssh-owner", message }));

  function wrapPtyAdapter(original: PtyAdapterShape): PtyAdapterShape {
    const wrapped: PtyAdapterShape = {
      ...original,
      ownedRuntimeForTarget: (id) => {
        if (!isProductionDirectSshTarget(id)) return original.ownedRuntimeForTarget?.(id);
        const selected = native.runtimeForTarget(id);
        return (
          selected && {
            ...selected,
            localSshClient: combined,
            nativeSshProduction: { inspect: inspectFor(id) },
          }
        );
      },
      spawn: (input) => {
        if (!isProductionDirectSshTarget(input.executionTargetId)) return original.spawn(input);
        // An owner being respawned is waited for by the new pane's reservation.
        if (!read() && !sshOwnerProductionRecentlyLost(OWNER_REATTACH_WAIT_MS))
          return refuse(
            `bigbud's SSH connection service is not running, so no terminal was started on ${SSH_HOST_PHRASE}.`,
          );
        // The manager's legacy executable, argv and env are not native launch operands.
        return routed(input);
      },
    };
    registerNativeDirectSshQuitCloser(wrapped, quitCloser);
    return wrapped;
  }

  const cwdOwner: DirectSshTerminalCwdOwner = {
    async probeCwd(input, signal) {
      signal.throwIfAborted();
      // The owner probe resolves the exact absolute directory; `~` stays refused.
      if (input.home || !input.cwd.startsWith("/"))
        throw new Error("An SSH terminal needs an absolute folder on the remote host.");
      // A new pane's folder probe holds no lease: it waits out an owner respawn too.
      const cwd = await withRespawnedOwner(
        read,
        input.executionTargetId,
        (owner) => owner.probeSshOwnerTerminalCwd(input.cwd),
        signal,
      );
      signal.throwIfAborted();
      return { kind: "resolved", cwd };
    },
  };

  return { wrapPtyAdapter, cwdOwner, quitCloser, port };
}
