import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import type { TerminalTransportOutcome } from "@bigbud/contracts/workspace/terminal.ts";

import { RemoteAgentConnectionPool } from "../remote-agent/remoteAgentConnectionPool.ts";
import type { RemoteAgentOwner, RemoteAgentOwnerStore } from "../remote-agent/remoteAgentOwners.ts";
import { remoteAgentPtyRequestDigest } from "../remote-agent/remoteAgentShellLaunch.ts";
import type { RemoteAgentRuntime } from "../remote-agent/remoteAgentRuntime.ts";
import { SshOwnerClientOwnerError } from "../ssh/sshOwnerClient.client.ts";
import type { OwnedPtyRuntime } from "../terminal/Services/OwnedPtyRuntime.ts";
import {
  NativeSshPtyHostLostError,
  UnsafeSshTerminalReattachError,
  type PtyAdapterShape,
  type PtySpawnInput,
} from "../terminal/Services/PTY.ts";
import {
  bindNativeDirectSshProcess,
  makeNativeDirectSshLifecycle,
  isNativeDirectSshHostLost,
  nativeDirectSshBinding,
  NATIVE_SSH_CONNECTION_PREFIX,
  observeNativeHostFailure,
} from "./localTerminalHost.directSsh.owner.lifecycle.ts";
import {
  localTerminalState,
  nativeSpawnError,
  nativeSpawnLogFacts,
  NativeTerminalPolicyError,
} from "./localTerminalHost.directSsh.owner.spawnError.ts";
import {
  type NativeDirectSshHookPane,
  type NativeDirectSshTerminalOpen,
  type NativeDirectSshTerminalOwner,
} from "./localTerminalHost.directSsh.owner.port.ts";

export interface NativeDirectSshTerminalOptions {
  readonly port: NativeDirectSshTerminalOwner;
  /**
   * U16 (production): the owner-listed shell path for a selected profile, or
   * `undefined` to refuse the profile. Absent: every shell profile is refused.
   */
  readonly shellFor?: (input: PtySpawnInput) => string | undefined;
  /** Registers a new pane's hook files with its target's relay; absent or failed: no hooks. */
  readonly hookRelay?: (
    targetId: string,
    files: NonNullable<PtySpawnInput["agentHookFiles"]>,
  ) => Promise<NativeDirectSshHookPane | undefined>;
  /** The shared terminal owner store, before narrowing it to the legacy local-host target. */
  readonly owners: () => RemoteAgentOwnerStore;
  /** Verified native build metadata in the existing local host's durable runtime format. */
  readonly runtime: RemoteAgentRuntime;
  /** True only when the owner handle was issued through the fresh-login-only capability. */
  readonly freshLoginOnly?: () => boolean;
  /** Verifies/mints the exact route before fresh-only owner methods can use its lease. */
  readonly authorizeFreshLoginLease?: (
    route: RemoteAgentOwner,
    signal: AbortSignal,
  ) => Promise<void>;
}

const identity = (value: string, max = 256) =>
  value.length > 0 && value.length <= max && /^[\x21-\x7e]+$/.test(value);

const sameReplacement = (
  stored: RemoteAgentOwner["replacementFor"],
  requested: NonNullable<PtySpawnInput["terminalReplacement"]>,
) =>
  stored?.originalThreadId === requested.originalThreadId &&
  stored.originalTerminalId === requested.originalTerminalId &&
  stored.originalOwnerKey === requested.originalOwnerKey &&
  stored.originalTarget === requested.originalTarget &&
  stored.originalResourceId === requested.originalResourceId &&
  stored.originalReservationId === requested.originalReservationId &&
  stored.originalEpoch === requested.originalEpoch &&
  stored.originalConnectionId === requested.originalConnectionId;

function paneOf(ownerKey: string | undefined) {
  const value: unknown = ownerKey === undefined ? null : JSON.parse(ownerKey);
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    JSON.stringify(value) !== ownerKey ||
    typeof value[0] !== "string" ||
    !value[0] ||
    typeof value[1] !== "string" ||
    !value[1] ||
    !identity(`terminal:${ownerKey}`)
  )
    throw new NativeTerminalPolicyError("This pane cannot open an SSH terminal.");
  return { threadId: value[0], terminalId: value[1] };
}

function openRequest(
  input: PtySpawnInput,
  targetId: string,
  pane: NativeDirectSshTerminalOpen["pane"],
  shellFor?: (input: PtySpawnInput) => string | undefined,
  hookEnvFile?: string,
): NativeDirectSshTerminalOpen {
  const cwd = input.remoteCwd;
  if (!cwd?.startsWith("/") || cwd.includes("\0") || Buffer.byteLength(cwd) > 4096)
    throw new NativeTerminalPolicyError(
      "An SSH terminal needs an absolute folder on the remote host.",
    );
  if (
    !Number.isInteger(input.cols) ||
    input.cols < 1 ||
    input.cols > 1000 ||
    !Number.isInteger(input.rows) ||
    input.rows < 1 ||
    input.rows > 500
  )
    throw new NativeTerminalPolicyError("The terminal size is too large.");
  const shell = input.shellProfile ? shellFor?.(input) : undefined;
  if (input.shellLaunch || (input.shellProfile && !shell) || input.hostLifecycle?.evictPtyId)
    throw new NativeTerminalPolicyError("An SSH terminal cannot be started this way.");
  return Object.freeze({
    pane: Object.freeze(pane),
    targetId,
    cwd,
    cols: input.cols,
    rows: input.rows,
    ...(shell === undefined ? {} : { shell }),
    ...(hookEnvFile === undefined ? {} : { hookEnvFile }),
  });
}

export function makeNativeDirectSshTerminal(
  options: NativeDirectSshTerminalOptions,
  isDirect: (target: string) => boolean,
  isClosed: () => boolean,
) {
  const { port, owners } = options;
  const lifecycle = makeNativeDirectSshLifecycle(options, isClosed, isDirect);
  // The manager's runtime shape still requires agent plumbing. Neither call may route to an agent.
  const noAgentRoute = async (): Promise<never> => {
    throw new NativeTerminalPolicyError("Native direct SSH has no remote-agent control route.");
  };
  const pool = new RemoteAgentConnectionPool({ create: noAgentRoute });
  const runtimeForTarget = (targetId: string): OwnedPtyRuntime | undefined =>
    isDirect(targetId)
      ? {
          targetId,
          owners,
          pool,
          control: noAgentRoute,
          pidNamespace: "backend-host",
          localSshClient: lifecycle,
        }
      : undefined;
  const spawn: PtyAdapterShape["spawn"] = Effect.fn("localTerminalHost.directSsh.nativeSpawn")(
    function* (input) {
      return yield* Effect.tryPromise({
        try: async (fiberSignal) => {
          const signal = input.recoverySignal
            ? AbortSignal.any([fiberSignal, input.recoverySignal])
            : fiberSignal;
          const assertAvailable = () => {
            signal.throwIfAborted();
            if (isClosed()) throw new Error("bigbud is shutting down its SSH terminals.");
          };
          assertAvailable();
          const targetId = input.executionTargetId;
          if (!targetId || !isDirect(targetId) || !identity(targetId))
            throw new NativeTerminalPolicyError("A direct SSH execution target is required.");
          const pane = paneOf(input.ownerKey);
          const key = `terminal:${input.ownerKey}`;
          const store = owners();
          const retained = await localTerminalState(() => store.get(key));
          const freshLoginOnly = options.freshLoginOnly?.() === true;
          assertAvailable();
          if (
            input.terminalReplacement &&
            retained &&
            !sameReplacement(retained.replacementFor, input.terminalReplacement)
          )
            throw new NativeTerminalPolicyError(
              "This SSH replacement pane is already bound to another source lease.",
            );
          if (retained?.replacementFor && !input.terminalReplacement)
            throw new NativeTerminalPolicyError(
              "This replacement pane is missing its source-lease proof.",
            );
          if (freshLoginOnly && retained && retained.freshLoginOnly !== true) {
            if (input.recoverOnly)
              throw new UnsafeSshTerminalReattachError("legacy-pane-unverified");
            throw new NativeTerminalPolicyError(
              "This pane belongs to an earlier SSH session and is fenced from fresh-login access. Open a new terminal.",
            );
          }
          if (retained?.target === targetId && isNativeDirectSshHostLost(retained))
            throw new NativeSshPtyHostLostError(SSH_HOST_PHRASE);
          if (
            retained &&
            input.replaceTerminalOwner &&
            !input.recoverOnly &&
            retained.state !== "terminal"
          )
            throw new NativeTerminalPolicyError(
              "The previous SSH terminal in this pane is not confirmed stopped, so no new one was started.",
            );
          if (
            retained &&
            !(
              retained.state === "terminal" &&
              input.replaceTerminalOwner &&
              !input.recoverOnly &&
              retained.target === targetId &&
              input.expectedRemoteResourceId === undefined
            )
          ) {
            if (
              retained.target !== targetId ||
              retained.state === "terminal" ||
              retained.state === "prepared" ||
              (input.expectedRemoteResourceId !== undefined &&
                retained.resourceId !== input.expectedRemoteResourceId)
            ) {
              if (input.recoverOnly && retained.state === "terminal")
                throw new UnsafeSshTerminalReattachError("lease-exited");
              if (
                input.recoverOnly &&
                input.expectedRemoteResourceId !== undefined &&
                retained.resourceId !== input.expectedRemoteResourceId
              )
                throw new UnsafeSshTerminalReattachError("stale-generation");
              throw new NativeTerminalPolicyError(
                "This pane's SSH terminal can no longer be restored, so no new one was started. Open a new terminal.",
              );
            }
            const binding = nativeDirectSshBinding(retained);
            if (freshLoginOnly) {
              if (!options.authorizeFreshLoginLease)
                throw new NativeTerminalPolicyError(
                  "This fresh SSH terminal could not prove ownership of its retained lease.",
                );
              await options.authorizeFreshLoginLease(retained, signal);
            }
            const attached = await port.reattach(binding, signal).catch(async (cause: unknown) => {
              if (cause instanceof SshOwnerClientOwnerError && cause.code === "operationDenied")
                throw new UnsafeSshTerminalReattachError("lease-not-owned", cause);
              if (cause instanceof SshOwnerClientOwnerError && cause.code === "staleGeneration")
                throw new UnsafeSshTerminalReattachError("stale-generation", cause);
              throw await observeNativeHostFailure(options, retained, cause);
            });
            return bindNativeDirectSshProcess(
              options,
              lifecycle,
              retained,
              attached,
              true,
              assertAvailable,
            );
          }
          if (input.recoverOnly || input.expectedRemoteResourceId !== undefined)
            throw new NativeTerminalPolicyError(
              "This pane has no SSH terminal to restore, so no new one was started. Open a new terminal.",
            );

          // Policy first: a refused request never registers hooks on the host.
          openRequest(input, targetId, pane, options.shellFor);
          const hooks =
            input.agentHookFiles && options.hookRelay
              ? await options.hookRelay(targetId, input.agentHookFiles).catch(() => undefined)
              : undefined;
          try {
            const request = openRequest(input, targetId, pane, options.shellFor, hooks?.envFile);
            const binding = await port.prepareOpen(request, signal);
            assertAvailable();
            if (
              binding.targetId !== targetId ||
              !identity(binding.ownerEpoch) ||
              !identity(binding.leaseId) ||
              !identity(binding.targetGeneration, 256 - NATIVE_SSH_CONNECTION_PREFIX.length)
            )
              throw new NativeTerminalPolicyError(
                "bigbud's SSH connection service returned an invalid terminal. Try again.",
              );
            const reservationId = randomUUID();
            const route = await localTerminalState(() =>
              store.reserve(
                {
                  ownerKey: key,
                  reservationId,
                  target: targetId,
                  runtime: options.runtime,
                  epoch: binding.ownerEpoch,
                  connectionId: NATIVE_SSH_CONNECTION_PREFIX + binding.targetGeneration,
                  resourceId: binding.leaseId,
                  digest: Buffer.from(
                    remoteAgentPtyRequestDigest({ target: targetId, cwd: request.cwd }),
                  ).toString("hex"),
                  terminalCwd: request.cwd,
                  ...(freshLoginOnly ? { freshLoginOnly: true } : {}),
                  ...(input.terminalReplacement
                    ? { replacementFor: input.terminalReplacement }
                    : {}),
                  // Reserve the possibly dispatched state before the only operation that can spawn.
                  // A crash, lost reply or failed observer never erases this fence.
                  state: "may-have-been-sent",
                  outputSequence: 0,
                  nextInputSequence: 1,
                  inputAcknowledged: 0,
                },
                retained?.state === "terminal" &&
                  input.replaceTerminalOwner === true &&
                  !input.recoverOnly,
                targetId,
                retained?.state === "terminal" ? retained : undefined,
              ),
            );
            if (route.reservationId !== reservationId)
              throw new NativeTerminalPolicyError(
                "Another request holds this pane's SSH binding; no duplicate dispatch was attempted.",
              );
            assertAvailable();
            if (freshLoginOnly) {
              if (!options.authorizeFreshLoginLease)
                throw new NativeTerminalPolicyError(
                  "This fresh SSH terminal could not prove ownership of its new lease.",
                );
              await options.authorizeFreshLoginLease(route, signal);
            }
            const attached = await port
              .open(request, nativeDirectSshBinding(route), signal)
              .catch(async (cause: unknown) => {
                throw await observeNativeHostFailure(options, route, cause);
              });
            const transportOutcome: TerminalTransportOutcome = {
              actualTransport: "direct-ssh",
              attemptedAgent: input.terminalTransportAttempt?.attemptedAgent ?? false,
              ...(input.terminalTransportAttempt?.failureCategory
                ? { failureCategory: input.terminalTransportAttempt.failureCategory }
                : {}),
            };
            const persisted = await store
              .update(
                key,
                (current) =>
                  current.reservationId === route.reservationId &&
                  current.resourceId === route.resourceId &&
                  current.epoch === route.epoch &&
                  current.connectionId === route.connectionId
                    ? { ...current, transportOutcome }
                    : current,
                targetId,
              )
              .catch(() => undefined);
            const openedRoute =
              persisted?.reservationId === route.reservationId &&
              persisted.resourceId === route.resourceId &&
              persisted.epoch === route.epoch &&
              persisted.connectionId === route.connectionId
                ? persisted
                : { ...route, transportOutcome };
            return bindNativeDirectSshProcess(
              options,
              lifecycle,
              openedRoute,
              attached,
              false,
              assertAvailable,
              hooks,
            );
          } catch (cause) {
            hooks?.release();
            throw cause;
          }
        },
        catch: nativeSpawnError,
      }).pipe(
        Effect.tapError((error) => {
          const failure = nativeSpawnLogFacts(error);
          return failure
            ? Effect.logWarning("native SSH terminal start failed without a typed refusal", failure)
            : Effect.void;
        }),
      );
    },
  );
  return { runtimeForTarget, spawn, lifecycle };
}
