import * as Effect from "effect/Effect";

import { isRemoteAgentExecutionTarget } from "../remote-agent/remoteAgentDefault.ts";
import type { RemoteAgentOwnerStore } from "../remote-agent/remoteAgentOwners.ts";
import type { RemoteAgentRuntime } from "../remote-agent/remoteAgentRuntime.ts";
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
import { parseSshExecutionTarget } from "./sshExecutionTarget.ts";
import { sshHostLabel } from "./sshHostLabel.ts";
import { RemoteAgentPtyLimitError } from "../remote-agent/remoteAgentPtyClient.types.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.client.ts";
import type { TargetBinding } from "./sshOwnerPickerProof.client.session.bind.ts";
import type { PickerProofBoundTarget } from "./sshOwnerPickerProof.client.session.types.ts";
import {
  makePickerProofTerminalAdapter,
  type PickerProofTerminalAdapterClient,
} from "./sshOwnerPickerProof.terminalAdapter.ts";
import {
  sshOwnerProductionRecentlyLost,
  type SshOwnerProductionRegistration,
} from "./sshOwnerProductionRegistry.ts";
import { OWNER_REATTACH_WAIT_MS, withOwnerReattach } from "./sshOwnerProductionRetry.ts";
import { descriptorServesTarget } from "./sshOwnerProductionTargets.ts";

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

type ProductionRead = () => SshOwnerProductionRegistration | undefined;
type TerminalClient = PickerProofTerminalAdapterClient &
  Pick<PickerProofBoundTarget, "probeProofTerminalCwd" | "inspectTerminal" | "listTerminalShells">;

export interface SshOwnerProductionTerminalOptions {
  readonly read: ProductionRead;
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
  parseSshExecutionTarget(id) !== null && !isRemoteAgentExecutionTarget(id);

/** The live owner's terminal client for this exact runtime target. */
async function terminalClientOn(
  live: SshOwnerProductionRegistration,
  targetId: string,
  binding: TargetBinding,
): Promise<TerminalClient> {
  const descriptor = await live.descriptorFor(targetId);
  if (!descriptorServesTarget(descriptor, targetId))
    throw new PickerProofOwnerError("targetMismatch");
  const bound = live.handle.target(descriptor, binding);
  return Object.assign(Object.create(bound) as PickerProofBoundTarget, {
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
  if (!live) throw new NativeSshPtyHostLostError(sshHostLabel(targetId));
  try {
    return await use(await terminalClientOn(live, targetId, { signal, background }));
  } catch (cause) {
    if (cause instanceof PickerProofOwnerError && cause.code === "ownerUnavailable")
      throw new NativeSshPtyHostLostError(sshHostLabel(targetId));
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
    if (!(cause instanceof PickerProofOwnerError)) throw cause;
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
    const port = makePickerProofTerminalAdapter(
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
  const native = makeNativeDirectSshTerminal(
    { port, owners, runtime, ...(options.shellFor ? { shellFor: options.shellFor } : {}) },
    isProductionDirectSshTarget,
    () => false,
  );
  const inspectFor = (targetId: string) => async (threadId: string, terminalId: string) => {
    const route = await owners().get(ownedTerminalOwnerRouteKey(threadId, terminalId));
    if (!route || route.target !== targetId || route.state === "terminal")
      throw new Error("This pane has no running SSH terminal.");
    const lease = Buffer.from(nativeDirectSshBinding(route).leaseId, "hex");
    const snapshot = await withProductionTerminalOwner(read, targetId, (owner) =>
      owner.inspectTerminal(lease),
    );
    return { shellPid: snapshot.shellPid, processes: snapshot.processes };
  };
  const { lifecycle } = native;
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
        return selected && { ...selected, nativeSshProduction: { inspect: inspectFor(id) } };
      },
      spawn: (input) => {
        if (!isProductionDirectSshTarget(input.executionTargetId)) return original.spawn(input);
        // An owner being respawned is waited for by the new pane's reservation.
        if (!read() && !sshOwnerProductionRecentlyLost(OWNER_REATTACH_WAIT_MS))
          return refuse(
            `bigbud's SSH connection service is not running, so no terminal was started on ${sshHostLabel(input.executionTargetId)}.`,
          );
        // The manager's legacy executable, argv and env are not native launch operands.
        return native.spawn(input);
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
        (owner) => owner.probeProofTerminalCwd(input.cwd),
        signal,
      );
      signal.throwIfAborted();
      return { kind: "resolved", cwd };
    },
  };

  return { wrapPtyAdapter, cwdOwner, quitCloser, port };
}
