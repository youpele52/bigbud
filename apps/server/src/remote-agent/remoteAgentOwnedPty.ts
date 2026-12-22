import { randomUUID } from "node:crypto";
import type { PtyProcess, PtySpawnInput } from "../terminal/Services/PTY.ts";
import type { RemoteAgentConnectionPool } from "./remoteAgentConnectionPool.ts";
import { RemoteAgentPtyClient } from "./remoteAgentPtyClient.create.ts";
import { RemoteAgentPtyProcess } from "./remoteAgentPtyClient.ts";
import { RemoteAgentPtyError } from "./remoteAgentPtyClient.types.ts";
import {
  RemoteAgentWorkspaceClient,
  RemoteAgentWorkspaceError,
} from "./remoteAgentWorkspaceClient.ts";
import { remoteAgentAdmission } from "./remoteAgentAdmission.ts";
import {
  reclaimDeadPreparedOwner,
  remoteAgentOwners,
  type RemoteAgentOwnerStore,
  type RemoteAgentOwner,
} from "./remoteAgentOwners.ts";
import { remoteAgentOwnedPtyLaunch } from "./remoteAgentOwnedPty.launch.ts";
import { openRemoteAgentControl, type RemoteAgentControl } from "./remoteAgentControl.ts";
import { pinRemoteAgentBuild } from "./remoteAgentInstall.registry.transitions.ts";
import { remoteAgentBuildId } from "./remoteAgentRuntime.ts";
import { currentRemoteAgentController } from "./remoteAgentController.ts";
import { makeRemotePtyRestartBarrier } from "./remoteAgentOwnedPty.restart.ts";
import {
  remoteAgentTerminalLaunch,
  type RemoteAgentCommandLaunch,
} from "./remoteAgentTerminalLaunch.ts";
import type { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import { RemoteAgentColdAttach, RemoteAgentOwnedInput } from "./remoteAgentOwnedPty.input.ts";
import { REMOTE_PTY_INPUT_RECONCILE } from "./remoteAgentPtyClient.reconcile.ts";
import {
  recoveredRemoteAgentPtyHostFeatures,
  remoteAgentOwnedPtyHostControls,
  remoteAgentPtyHostFeatures,
  type RemoteAgentPtyHostFeatures,
} from "./remoteAgentOwnedPty.host.ts";
import type { ShellHostScope } from "@bigbud/contracts/workspace/terminalShell.ts";
import {
  remoteAgentPtyCreateLifecycleFields,
  remoteAgentPtyWorkspaceHandle,
  type RemoteAgentPtyCreateDefaults,
} from "./remoteAgentPtyClient.lifecycle.ts";

export interface OwnedRemoteAgentPtyOptions {
  /** Local supervisor callers share durable ownership without resolving an SSH control endpoint. */
  readonly openControl?: (target: string) => Promise<Pick<RemoteAgentControl, "registry">>;
  readonly resolveShellHost?: (target: string) => ShellHostScope;
  /**
   * Protocol 1.9 create defaults (`lifecycle_managed`, `activity_source`, `local_launch`, ...).
   * `PtySpawnInput.hostLifecycle` overrides them per spawn; each is sent only when advertised.
   */
  readonly hostLifecycle?: RemoteAgentPtyCreateDefaults;
  /** The full spawn environment, used only when the create carries `local_launch` (S6). */
  readonly localLaunchEnvironment?: (
    input: PtySpawnInput,
  ) => ReadonlyArray<{ readonly name: string; readonly value: string }>;
  /** A profile-less command for a `local_launch` create (Direct SSH in the local host, M7). */
  readonly commandLaunch?: (input: PtySpawnInput) => RemoteAgentCommandLaunch | undefined;
  /** Remote-agent PTYs expose their host's policy, scoped quit and events (never the local host). */
  readonly remoteHostControls?: boolean;
  /** Protocol 1.10 X2 inventory identity for this pane. */
  readonly paneIdentity?: (input: PtySpawnInput) => {
    readonly threadId: string;
    readonly paneId: string;
    readonly kind: "local" | "managed-ssh";
  };
}

/** Application terminal identity is resolved durably BEFORE generating a PTY ID or opening a workspace. */
export function makeOwnedRemoteAgentPty(
  pool: RemoteAgentConnectionPool,
  storeFor: () => RemoteAgentOwnerStore = remoteAgentOwners,
  resolveBinding = remoteAgentAdmission.resolveBinding,
  options: OwnedRemoteAgentPtyOptions = {},
) {
  const openControl = options.openControl ?? openRemoteAgentControl;
  return async (input: PtySpawnInput): Promise<PtyProcess> => {
    if (!input.ownerKey || !input.executionTargetId || !input.remoteCwd)
      throw new Error("Remote terminal owner identity is required.");
    const store = storeFor();
    const key = `terminal:${input.ownerKey}`;
    const controller = currentRemoteAgentController();
    let cold = input.recoverOnly ? new RemoteAgentColdAttach(input.recoverySignal) : undefined;
    const observe = <T>(operation: Promise<T>): Promise<T> =>
      cold ? cold.observe(operation) : operation;
    const retainedOwner = await observe(store.get(key));
    if (retainedOwner && retainedOwner.state !== "terminal")
      cold ??= new RemoteAgentColdAttach(input.recoverySignal);
    if (
      input.expectedRemoteResourceId &&
      (!input.recoverOnly || retainedOwner?.resourceId !== input.expectedRemoteResourceId)
    )
      throw new Error("Discovered terminal identity changed; refresh discovery before attaching.");
    let owner = await observe(reclaimDeadPreparedOwner(store, retainedOwner));
    // Recovery is attach-only, including after a dead prepared reservation was reclaimed.
    if (input.recoverOnly && (!owner || owner.state === "terminal"))
      throw new Error(
        "Existing terminal history has no durable remote PTY identity. Its outcome is unknown; no replacement was spawned.",
      );
    let created = false;
    const launch = remoteAgentOwnedPtyLaunch(input, owner, options.resolveShellHost);
    const { digest } = launch;
    if (!owner || owner.state === "terminal") {
      const binding = owner
        ? { runtime: owner.runtime, expectedEpoch: owner.epoch }
        : await resolveBinding(input.executionTargetId);
      if (!binding) throw new Error("Connect a new remote session before opening a terminal.");
      const resourceId = randomUUID();
      const reservationId = randomUUID();
      owner = await store.reserve(
        {
          ownerKey: key,
          controllerId: controller.id,
          controllerPid: controller.pid,
          controllerStartedAt: controller.startedAt,
          reservationId,
          target: input.executionTargetId,
          runtime: binding.runtime,
          epoch: binding.expectedEpoch,
          connectionId:
            "connectionId" in binding && binding.connectionId
              ? binding.connectionId
              : binding.runtime.generation,
          resourceId,
          digest,
          terminalCwd: input.remoteCwd,
          ...(launch.shellLaunch ? { shellLaunch: launch.shellLaunch } : {}),
          state: "prepared",
          outputSequence: 0,
          nextInputSequence: 1,
          inputAcknowledged: 0,
        },
        true,
      );
      created = owner.reservationId === reservationId;
    }
    if (!created && owner.state === "prepared" && owner.reservationId)
      throw new RemoteAgentPtyError(
        "PTY_IN_PROGRESS",
        "Another request is preparing this remote terminal; no duplicate dispatch was attempted.",
      );
    if (owner.target !== input.executionTargetId || owner.digest !== digest)
      throw new Error(
        "Existing terminal belongs to a different workspace; its outcome must be resolved before replacement.",
      );
    if (owner.state === "terminal")
      throw new Error("This terminal's remote process exited. Open a new terminal ID.");
    const binding = { runtime: owner.runtime, expectedEpoch: owner.epoch };
    const resourceId = owner.resourceId;
    const rollbackPrepared = async () => {
      if (!created) return;
      await store.rollbackPrepared?.(key, resourceId);
    };
    let connection: Awaited<ReturnType<typeof pool.getBound>>;
    let control: Pick<RemoteAgentControl, "registry">;
    try {
      connection = await observe(
        pool.getBound(owner.target, binding, [
          "terminal.pty",
          "workspace.files",
          ...(created && owner.shellLaunch ? ["terminal.shell-profiles"] : []),
        ]),
      );
      control = await observe(openControl(owner.target));
    } catch (cause) {
      try {
        await rollbackPrepared();
      } catch {
        // Keep the durable owner when a local rollback cannot be proven.
      }
      throw cause;
    }
    const ownerTarget = owner.target;
    const ownedInput =
      connection.supportsCapability?.(REMOTE_PTY_INPUT_RECONCILE) === true
        ? await observe(RemoteAgentOwnedInput.claim(store, owner))
        : undefined;
    if (ownedInput) owner = ownedInput.snapshot();
    const reconnect = () => pool.getBound(ownerTarget, binding, ["terminal.pty"]);
    const buildId = remoteAgentBuildId(owner.runtime);
    const pinOwner = `${key}:${owner.resourceId}`;
    const update = (transition: (current: RemoteAgentOwner) => RemoteAgentOwner) =>
      store.update(key, (current) =>
        current.resourceId === resourceId ? transition(current) : current,
      );
    const releaseDefinitiveFailure = async () => {
      await update((current) => ({ ...current, state: "terminal" }));
      await control.registry.update((state) => ({
        ...state,
        revision: state.revision + 1,
        pins: state.pins.filter((pin) => pin.owner !== pinOwner),
      }));
    };
    const markUnknownFailure = async () => {
      await update((current) => ({ ...current, state: "outcome-unknown" }));
    };
    let process: RemoteAgentPtyProcess;
    let features: RemoteAgentPtyHostFeatures;
    try {
      await observe(
        control.registry.update((state) => pinRemoteAgentBuild(state, pinOwner, buildId)),
      );
      cold?.signal.throwIfAborted();
      if (!created || owner.state !== "prepared") {
        process = new RemoteAgentPtyProcess(connection, owner.resourceId, reconnect);
        features = recoveredRemoteAgentPtyHostFeatures(owner, connection, options.hostLifecycle);
        process.restoreSequences(
          owner.outputSequence,
          owner.nextInputSequence,
          owner.inputResolved ?? owner.inputAcknowledged,
        );
        try {
          await observe(process.attach(owner.outputSequence, cold?.signal));
        } catch (cause) {
          // Retire only this provisional observer. Durable ownership and the child survive.
          process.detach();
          throw cause;
        }
      } else {
        // Resolved before dispatch can begin, so an unusable environment never strands an owner.
        const lifecycle = remoteAgentPtyCreateLifecycleFields(connection, {
          ...options.hostLifecycle,
          ...input.hostLifecycle,
          agentHookFiles: input.agentHookFiles,
        });
        const localEnvironment =
          lifecycle.localLaunch && options.localLaunchEnvironment
            ? options.localLaunchEnvironment(input)
            : undefined;
        features = remoteAgentPtyHostFeatures(lifecycle);
        owner = await update((current) => ({
          ...current,
          state: "may-have-been-sent",
          hostFeatures: features,
        }));
        const workspaceHandle = remoteAgentPtyWorkspaceHandle(connection, {
          target: owner.target,
          cwd: input.remoteCwd,
          resourceId: owner.resourceId,
        });
        try {
          await new RemoteAgentWorkspaceClient(connection).openWorkspace(
            workspaceHandle,
            input.remoteCwd,
          );
        } catch (cause) {
          if (cause instanceof RemoteAgentWorkspaceError) await releaseDefinitiveFailure();
          else await markUnknownFailure();
          throw cause;
        }
        process = await new RemoteAgentPtyClient(connection, reconnect).create({
          ptyId: owner.resourceId,
          requestDigest: Buffer.from(owner.digest, "hex"),
          workspaceHandle,
          cwd: "",
          ...remoteAgentTerminalLaunch(
            input.env,
            owner.shellLaunch,
            localEnvironment,
            options.commandLaunch?.(input),
          ),
          cols: input.cols,
          rows: input.rows,
          lifecycle,
          ...(options.paneIdentity ? { paneIdentity: options.paneIdentity(input) } : {}),
          onRejected: releaseDefinitiveFailure,
        });
      }
    } catch (cause) {
      try {
        await rollbackPrepared();
      } catch {
        // Conditional rollback never removes possibly dispatched ownership; remote pins stay conservative.
      }
      throw cause;
    }
    process.setDurability({
      allocated: (sequence, bytes) =>
        ownedInput
          ? ownedInput.allocated(sequence, bytes)
          : update((current) => ({ ...current, nextInputSequence: sequence + 1 })).then(
              () => undefined,
            ),
      acknowledged: (sequence) =>
        ownedInput
          ? ownedInput.acknowledged(sequence)
          : update((current) => ({
              ...current,
              inputAcknowledged: Math.max(current.inputAcknowledged, sequence),
            })).then(() => undefined),
      output: (sequence) =>
        update((current) => ({
          ...current,
          outputSequence: Math.max(sequence, current.outputSequence),
        })).then(() => undefined),
      ...(ownedInput
        ? {
            reconcile: (connection: RemoteAgentConnection, signal: AbortSignal) =>
              ownedInput.reconcile(connection, signal),
          }
        : {}),
    });
    try {
      await observe(process.reconcileInput(cold?.signal));
      cold?.signal.throwIfAborted();
    } catch (cause) {
      process.detach();
      throw cause;
    }
    const restartBarrier = makeRemotePtyRestartBarrier(
      () => process.close(true),
      () => process.sendSignal("SIGKILL"),
    );
    process.onExit(() => {
      const persisted = update((current) => ({
        ...current,
        state: process.interruptionReason ? "outcome-unknown" : "terminal",
        ...(process.interruptionReason ? { interruptionReason: "restart" as const } : {}),
      })).then((owner) => {
        if (
          owner.resourceId !== resourceId ||
          (!process.interruptionReason && owner.state !== "terminal")
        ) {
          throw new Error(
            "Remote terminal owner changed before durable termination; replacement is unsafe.",
          );
        }
        // An interruption is not a terminal receipt. Retain the build pin with
        // outcome-unknown ownership so both managed and external recovery stay safe.
        if (process.interruptionReason) return;
        return control.registry.update((state) => ({
          ...state,
          revision: state.revision + 1,
          pins: state.pins.filter((pin) => pin.owner !== pinOwner),
        }));
      });
      restartBarrier.recordExit(!process.interruptionReason, persisted);
      void persisted.catch(() => {
        /* Failure retains the remote pin; never discard recovery evidence. */
      });
    });
    const removeRestartListener = pool.onRuntimeRestart(binding, () =>
      process.interrupt("remote-service-restarted"),
    );
    process.onExit(removeRestartListener);
    const requestedProfile = owner.shellLaunch?.requestedProfile;
    return {
      pidDomain: "remote",
      recovered: !created,
      remoteResourceId: resourceId,
      prepareRestart: async () => {
        await restartBarrier.prepareRestart();
        process.retireControlRequests();
      },
      detach: () => {
        process.detach();
        removeRestartListener();
      },
      reconnectRemote: (signal) => process.confirmAttachment(signal),
      detachRemote: async () => {
        await process.detachRemote();
        removeRestartListener();
      },
      get pid() {
        return process.pid;
      },
      get launchStatus() {
        return process.launchStatus;
      },
      get interruptionReason() {
        return process.interruptionReason;
      },
      get shellUnconfirmedLaunch() {
        return requestedProfile && process.launchStatus === "unconfirmed"
          ? { status: "unconfirmed" as const, requestedProfile }
          : undefined;
      },
      // Host capabilities only for what this PTY's create asked for (never the connection's).
      ...remoteAgentOwnedPtyHostControls(process, features, options.remoteHostControls, owner),
      write: (data) => process.write(data),
      resize: (cols, rows) => process.resize(cols, rows),
      kill: (signal) => process.kill(signal),
      onExit: (callback) => process.onExit(callback),
      onData: (callback) => {
        if (!created)
          callback(
            "\r\n[Remote terminal restored. Output history may contain a gap after server restart.]\r\n",
          );
        const removeError = process.onError((error) =>
          callback(`\r\n[Remote terminal: ${error.message}]\r\n`),
        );
        const removeData = process.onData(callback);
        return () => {
          removeError();
          removeData();
        };
      },
    };
  };
}
