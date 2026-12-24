import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import { connectProductionTerminalHelper } from "../remote-agent/remoteAgentConnection.owner.production.terminal.ts";
import { makeOwnedRemoteAgentPty } from "../remote-agent/remoteAgentOwnedPty.ts";
import type { RemoteAgentRuntimeBinding } from "../remote-agent/remoteAgentConnectionPool.ts";
import { remoteAgentBuildId, remoteAgentRuntimeEqual } from "../remote-agent/remoteAgentRuntime.ts";
import { openRemoteAgentControl } from "../remote-agent/remoteAgentControl.ts";
import { releaseRemoteAgentPin } from "../remote-agent/remoteAgentInstall.registry.transitions.ts";
import type { RemoteAgentOwner, RemoteAgentOwnerStore } from "../remote-agent/remoteAgentOwners.ts";
import { closeRemotePty } from "../remote-agent/remoteAgentPtyClient.request.ts";
import {
  PtySpawnError,
  type PtySpawnInput,
  type PtyAdapterShape,
} from "../terminal/Services/PTY.ts";
import type { OwnedPtyLocalSshClient } from "../terminal/Services/OwnedPtyRuntime.ts";
import {
  HELPER_CONNECTION_PREFIX,
  inspectHelperOwner,
  verifiedHelperPid,
  isHelperOwner,
} from "./terminalHelper.identity.ts";

type Open = typeof connectProductionTerminalHelper;
type Connected = Awaited<ReturnType<Open>>;
interface Options {
  readonly available?: () => boolean;
  readonly enabled: (target: string) => boolean;
  readonly owners: () => RemoteAgentOwnerStore;
  readonly open?: Open;
  readonly control?: typeof openRemoteAgentControl;
}

// A connection belongs to exactly one pane. No terminal helper is admitted to the
// full-agent connection pool or selected for workspace operations.
async function spawnHelper(
  input: PtySpawnInput,
  target: string,
  options: Options,
  signal: AbortSignal,
) {
  const open = options.open ?? connectProductionTerminalHelper;
  const lifetime = new AbortController();
  const cancelled = () => dispose();
  signal.throwIfAborted();
  signal.addEventListener("abort", cancelled, { once: true });
  let current: Connected | undefined;
  let initial: Connected | undefined;
  const dispose = () => {
    lifetime.abort();
    current?.connection.close();
    current = undefined;
  };
  let revision = 0;
  const acquire = async (
    binding?: RemoteAgentRuntimeBinding,
    attempt?: AbortSignal,
    owner?: RemoteAgentOwner,
  ) => {
    const active = attempt ? AbortSignal.any([lifetime.signal, attempt]) : lifetime.signal;
    active.throwIfAborted();
    const generation = ++revision;
    const result = await open({
      executionTargetId: target,
      ...(!binding ? { start: "enabled-pane" as const } : {}),
      runtime: binding?.runtime,
      expectedEpoch: binding?.expectedEpoch,
      signal: active,
    });
    try {
      active.throwIfAborted();
      if (owner) await verifiedHelperPid(result.connection, owner, active);
      active.throwIfAborted();
      if (generation !== revision) throw new Error("Terminal helper connection superseded.");
    } catch (error) {
      result.connection.close();
      throw error;
    }
    current?.connection.close();
    current = result;
    return result;
  };
  const spawn = makeOwnedRemoteAgentPty(
    {
      async getBound(id, binding, required = []) {
        if (id !== target) throw new Error("Terminal helper target mismatch.");
        const connected = initial ?? (await acquire(binding));
        initial = undefined;
        if (
          !remoteAgentRuntimeEqual(connected.runtime, binding.runtime) ||
          connected.hello.agentEpoch !== binding.expectedEpoch ||
          required.some((name) => !connected.connection.supportsCapability(name))
        )
          throw new Error("Terminal helper binding changed.");
        return connected.connection;
      },
      // Disposal only closes the SSH proxy; remote PTYs outlive observers.
      onRuntimeRestart: () => dispose,
    },
    options.owners,
    async (id) => {
      if (id !== target) throw new Error("Terminal helper target mismatch.");
      initial = await acquire();
      return {
        runtime: initial.runtime,
        expectedEpoch: initial.hello.agentEpoch,
        connectionId: HELPER_CONNECTION_PREFIX + randomUUID(),
      };
    },
    {
      terminalHelper: {
        signal: lifetime.signal,
        reconnect: async (owner, attempt) =>
          (await acquire({ runtime: owner.runtime, expectedEpoch: owner.epoch }, attempt, owner))
            .connection,
      },
      openControl: options.control ?? openRemoteAgentControl,
    },
  );
  try {
    const process = await spawn(input);
    if (lifetime.signal.aborted) {
      process.detach?.();
      throw new Error("Terminal helper connection cancelled.");
    }
    return process;
  } catch (error) {
    dispose();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancelled);
  }
}

/** A preference affects fresh default-shell launches only. Existing owners always win. */
export function routeTerminalHelper(
  options: Options,
  native: PtyAdapterShape["spawn"],
): PtyAdapterShape["spawn"] {
  return (input) => {
    const target = input.executionTargetId;
    if (!target || !input.ownerKey) return native(input);
    return Effect.gen(function* () {
      const fail = (cause: unknown) =>
        new PtySpawnError({
          adapter: "terminal-helper",
          message:
            "Cannot confirm the persistent terminal. Check the installed helper and SSH connection. No replacement was requested.",
          cause,
        });
      const owner = yield* Effect.tryPromise({
        try: () => options.owners().get(`terminal:${input.ownerKey}`),
        catch: fail,
      });
      const retained = owner && owner.state !== "terminal";
      const useHelper = retained
        ? isHelperOwner(owner)
        : !input.shellProfile &&
          !input.shellLaunch &&
          !input.terminalReplacement &&
          !input.terminalTransportAttempt &&
          options.enabled(target);
      if (!useHelper) return yield* native(input);
      if (options.available?.() === false)
        return yield* fail(new Error("Full SSH authority is unavailable."));
      if (
        input.shellLaunch ||
        input.shellProfile ||
        input.terminalReplacement ||
        input.hostLifecycle?.evictPtyId ||
        !input.remoteCwd ||
        (owner && owner.target !== target)
      )
        return yield* fail(new Error("Unsupported terminal helper launch."));
      return yield* Effect.tryPromise({
        try: (signal) =>
          spawnHelper(
            input,
            target,
            options,
            input.recoverySignal ? AbortSignal.any([signal, input.recoverySignal]) : signal,
          ),
        catch: fail,
      });
    });
  };
}

/** Hosted SSH close/delete checks dispatch by durable owner, even after opt-out. */
export function withHelperLifecycle(
  options: Options,
  native: OwnedPtyLocalSshClient,
): OwnedPtyLocalSshClient {
  const inspect = async (owner: RemoteAgentOwner, close: boolean, signal?: AbortSignal) => {
    const current = await options.owners().get(owner.ownerKey);
    if (
      !current ||
      current.resourceId !== owner.resourceId ||
      current.connectionId !== owner.connectionId ||
      current.target !== owner.target ||
      current.epoch !== owner.epoch ||
      current.digest !== owner.digest ||
      current.helperPid !== owner.helperPid ||
      !remoteAgentRuntimeEqual(owner.runtime, current.runtime)
    )
      throw new Error("Terminal helper owner changed.");
    if (current.state === "terminal") return "gone" as const;
    const { connection } = await (options.open ?? connectProductionTerminalHelper)({
      executionTargetId: owner.target,
      runtime: owner.runtime,
      expectedEpoch: owner.epoch,
      signal,
    });
    try {
      let entry = await inspectHelperOwner(connection, owner, signal);
      if (
        !entry.verifiedExit &&
        entry.state === "running" &&
        entry.lifecycleManaged &&
        entry.pid > 0
      ) {
        if (!close) return "live" as const;
        await closeRemotePty(
          connection,
          owner.resourceId,
          true,
          signal ?? AbortSignal.timeout(15000),
        );
        const after = await inspectHelperOwner(connection, owner, signal);
        if (after.pid !== entry.pid) throw new Error("Terminal helper PID changed.");
        entry = after;
      }
      if (!entry.verifiedExit) throw new Error("Terminal helper exit unconfirmed.");
      await options.owners().update(
        owner.ownerKey,
        (row) => {
          if (row.resourceId !== owner.resourceId || row.connectionId !== owner.connectionId)
            throw new Error("Terminal helper owner changed.");
          return { ...row, state: "terminal" };
        },
        owner.target,
      );
      const control = await (options.control ?? openRemoteAgentControl)(owner.target);
      const pin = `${owner.ownerKey}:${owner.resourceId}`;
      await control.registry.update((state) =>
        state.pins.some((p) => p.owner === pin && p.buildId === remoteAgentBuildId(owner.runtime))
          ? releaseRemoteAgentPin(state, pin)
          : state,
      );
      return "gone" as const;
    } finally {
      connection.close();
    }
  };
  return {
    ...native,
    status: (owner, signal) =>
      isHelperOwner(owner)
        ? inspect(owner, false, signal).catch(() => "unknown" as const)
        : native.status(owner, signal),
    close: async (owner, signal) => {
      if (isHelperOwner(owner)) await inspect(owner, true, signal);
      else await native.close(owner, signal);
    },
  };
}
