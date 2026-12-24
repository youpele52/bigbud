import { reportSshOwnerDiagnostic } from "./sshOwnerDiagnostics.ts";
import { makeSshOwnerClientTrustMethods } from "./sshOwnerClient.client.trust.ts";
import { makeSshOwnerProviderProbe } from "./sshOwnerClient.client.providerLease.ts";
import * as Effect from "effect/Effect";
import { makeSshOwnerClientHealthClient } from "./sshOwnerClient.client.health.ts";
import {
  makeSshOwnerClientListClient,
  type SendPickerCancel,
} from "./sshOwnerClient.client.list.ts";
import {
  encodeStorageSnapshot,
  OWNER_MAJOR,
  SshOwnerClientOwnerError,
  type SshOwnerClientOperation,
} from "./sshOwnerClient.codec.ts";
import { makeSshOwnerClientWorkspaceClient } from "./sshOwnerClient.client.workspace.ts";
import { makeSshOwnerClientTerminalClient } from "./sshOwnerClient.client.terminal.ts";
import { makeSshOwnerClientAgentActionClient } from "./sshOwnerClient.client.agentAction.ts";
import { makeSshOwnerClientPeerProductionClient } from "./sshOwnerClient.client.peerProduction.ts";
import * as ownerWide from "./sshOwnerClient.client.session.ownerWide.ts";
import { makeSshOwnerClientProxyApprovalClient } from "./sshOwnerClient.client.proxyApproval.ts";
import { makeSshOwnerClientAliasClient } from "./sshOwnerClient.client.aliases.ts";
import type { SshOwnerAgentProxyOperation } from "./sshOwnerClient.codec.agentProxy.ts";
import { invalid as invalidProtocol } from "./sshOwnerClient.codec.wire.ts";
import { credentialPromptFor } from "./sshOwnerClient.client.credentialPrompt.ts";
import type { SshOwnerClientPipe } from "./sshOwnerClient.pipe.ts";
import { makeSshOwnerClientDeploymentClient } from "./sshOwnerClient.deployment.ts";
import { descriptorRuntimeId } from "./sshConnectionStates.ts";
import { makeSshOwnerTrackedGitClient } from "./sshOwnerClient.client.trackedPush.ts";
import { hydrateSshOwnerClientTarget } from "./sshOwnerClient.storage.ts";
import {
  acceptSshOwnerClientHello,
  type ExpectedReconciliation,
} from "./sshOwnerClient.client.hello.ts";
import { encodeReconcileSnapshot } from "./sshOwnerClient.codec.reconciliation.ts";
import {
  readSshOwnerFreshLoginHydrationSnapshot,
  readSshOwnerHydrationSnapshot,
  type SshOwnerHydrationSnapshot,
} from "./sshOwnerProductionHydration.ts";
import {
  createSessionExchange,
  EMPTY,
  type TargetState,
} from "./sshOwnerClient.client.session.exchange.ts";
import {
  makeSessionQueue,
  markUnsent,
  type SessionQueueRunOptions,
} from "./sshOwnerClient.client.session.queue.ts";
import { makeSessionTargetConnections } from "./sshOwnerClient.client.session.targetConnection.ts";
import { makeBindTarget } from "./sshOwnerClient.client.session.bind.ts";
import { makeAgentStatusThrottle } from "./sshOwnerClient.client.session.agentStatus.ts";

/** A skipped agent-proxy status poll still runs at least this often. */
const AGENT_STATUS_MAX_SKIP_MS = 10_000;
import { EMPTY_SNAPSHOT, hydrated } from "./sshOwnerClient.client.session.storage.ts";
import {
  type SshOwnerClientBoundTarget,
  type SshOwnerClientOwner,
  type SshOwnerClientSessionOptions,
} from "./sshOwnerClient.client.session.types.ts";

export type {
  SshOwnerClientBoundTarget,
  SshOwnerClientOwner,
  SshOwnerClientSessionOptions,
} from "./sshOwnerClient.client.session.types.ts";

export async function openSshOwnerClientSession(
  pipe: SshOwnerClientPipe,
  {
    targetId,
    sql,
    major,
    profileBinding,
    profileScope,
    freshLoginOnly,
  }: Required<Omit<SshOwnerClientSessionOptions, "targetId" | "profileScope" | "freshLoginOnly">> &
    Pick<SshOwnerClientSessionOptions, "targetId" | "profileScope" | "freshLoginOnly">,
  handshake: () => ReturnType<SshOwnerClientPipe["exchange"]>,
  sendPickerCancel?: SendPickerCancel,
  onLost?: (listener: () => void) => () => void,
) {
  const states = new Map<string, TargetState>();
  const primary: TargetState | undefined =
    targetId === undefined ? undefined : { targetId, generation: EMPTY };
  if (primary) states.set(primary.targetId, primary);
  let ownerEpoch: Uint8Array;
  let ownerMultiTarget = false;
  let aliasDescriptor: Uint8Array | undefined;
  let ownerCapabilities: ReadonlySet<string> = new Set();
  let defaultTarget: TargetState | undefined;
  let reconciliation: SshOwnerClientOwner["reconciliation"];
  let acknowledgedSnapshot: SshOwnerHydrationSnapshot | undefined;
  try {
    let first = await handshake();
    if (major !== OWNER_MAJOR) throw new SshOwnerClientOwnerError("versionIncompatible");
    // A production owner requests the restart reconciliation before it accepts
    // the session. Answer every round; the acknowledgement is bound to the last.
    let expected: ExpectedReconciliation | undefined;
    let reconciliationFailed = false;
    while (first.kind === "reconcileHydrate") {
      const round = first;
      if (profileScope === undefined) return invalidProtocol();
      let snapshot: SshOwnerHydrationSnapshot = EMPTY_SNAPSHOT;
      let error: "storageUnavailable" | undefined;
      try {
        snapshot = await Effect.runPromise(
          freshLoginOnly
            ? readSshOwnerFreshLoginHydrationSnapshot(sql, profileScope)
            : readSshOwnerHydrationSnapshot(sql, profileScope),
        );
      } catch {
        error = "storageUnavailable";
        reconciliationFailed = true;
      }
      const encoded = encodeReconcileSnapshot(round.requestId, snapshot, error);
      if (error === undefined) acknowledgedSnapshot = snapshot;
      expected = { requestId: round.requestId, digest: encoded.digest };
      first = await pipe.exchange(encoded.payload);
    }
    let accepted: ReturnType<typeof acceptSshOwnerClientHello>;
    if (first.kind === "storageHydrate") {
      // Pinned fixture handshake: storage first, then acceptance.
      if (!primary || first.targetId !== primary.targetId) return invalidProtocol();
      try {
        primary.snapshot = await hydrateSshOwnerClientTarget(sql, primary.targetId);
      } catch {
        await pipe
          .exchange(encodeStorageSnapshot(primary.targetId, undefined))
          .catch(() => undefined);
        throw new SshOwnerClientOwnerError("storageUnavailable");
      }
      accepted = acceptSshOwnerClientHello(
        await pipe.exchange(encodeStorageSnapshot(primary.targetId, primary.snapshot)),
        major,
        profileBinding,
      );
      primary.generation = accepted.generation;
      defaultTarget = primary;
    } else if (first.kind === "helloAccepted") {
      // Production owner without a pinned target: acceptance first; each target
      // hydrates on its first admitted request.
      accepted = acceptSshOwnerClientHello(first, major, profileBinding, expected);
      if (reconciliationFailed && accepted.reconciliation !== undefined) return invalidProtocol();
      if (accepted.multiTarget) {
        if (primary) {
          primary.generation = EMPTY;
          defaultTarget = primary;
        }
      } else {
        if (!primary) return invalidProtocol();
        primary.generation = accepted.generation;
        defaultTarget = primary;
      }
    } else return invalidProtocol();
    ({ ownerEpoch, aliasDescriptor } = accepted);
    ownerMultiTarget = accepted.multiTarget;
    ownerCapabilities = accepted.capabilities;
    reconciliation =
      accepted.reconciliation === undefined
        ? undefined
        : {
            acknowledged: accepted.reconciliation.acknowledged,
            retirements: accepted.reconciliation.retirements,
            panes: accepted.reconciliation.panes,
          };
  } catch (error) {
    await pipe.close();
    if (
      major !== OWNER_MAJOR &&
      error instanceof SshOwnerClientOwnerError &&
      error.code === "ownerUnavailable"
    ) {
      throw new SshOwnerClientOwnerError("versionIncompatible");
    }
    throw error;
  }
  let closed = false;
  // One FIFO queue serialises every request on the single owner pipe (see the module):
  // concurrency waits its turn and is never refused.
  const queue = makeSessionQueue();
  // A fail-closed session (for example `outcomeUnknown` on a mutation) is a lost owner for its
  // holder: `onLost` fires so the boot layer respawns or re-attaches. Detach never fires it.
  const failListeners = new Set<() => void>();
  let failed = false;
  const failClosed = (reason: string) => {
    const first = !closed;
    if (first) reportSshOwnerDiagnostic({ kind: "sessionClosed", reason });
    closed = true;
    queue.close();
    connections.stop();
    void pipe.close();
    if (!first || failed) return;
    failed = true;
    for (const listener of Array.from(failListeners)) listener();
  };
  const exchange = createSessionExchange({
    pipe,
    sql,
    ownerEpoch,
    states,
    failClosed,
    multiTarget: ownerMultiTarget,
    capabilities: ownerCapabilities,
  });
  const run = exchange.run;
  const admit = <T>(start: () => Promise<T>, options?: SessionQueueRunOptions): Promise<T> => {
    const unavailable = () => markUnsent(new SshOwnerClientOwnerError("ownerUnavailable"));
    if (closed) return Promise.reject(unavailable());
    // A request admitted before a close still reports the close typed (never sent) at its turn.
    return queue.run(() => {
      if (closed) throw unavailable();
      return start();
    }, options);
  };
  // One connection state per target, shared by every binding of it (see the module).
  const connections = makeSessionTargetConnections({
    production: ownerMultiTarget,
    closed: () => closed,
    withdraw: (id) => void queue.withdraw(id),
    // Handshake and heartbeat requests: the same prompt conversion as any bound request.
    send: (id, operation, options) => {
      const raw = (op: SshOwnerClientOperation) => admit(() => run(states.get(id), op), options);
      const runtimeId = descriptorRuntimeId(states.get(id)?.descriptor ?? {}) ?? id;
      return raw(operation).catch(async (error: unknown) => {
        throw await credentialPromptFor(error, operation, runtimeId, raw);
      });
    },
  });
  const execute = (
    operation: SshOwnerClientOperation,
    beforeDispatch?: (id: Uint8Array) => void,
    options?: SessionQueueRunOptions,
  ) => admit(() => run(defaultTarget, operation, beforeDispatch), options);
  // U24 owner-wide peer verbs name no target (a fresh scope per request).
  const executeOwnerWide = (operation: SshOwnerClientOperation) =>
    admit(() => run(ownerWide.ownerWideScope(), operation));

  const bindTarget = makeBindTarget({
    states,
    connections,
    admit,
    run,
    ownerEpoch: () => ownerEpoch,
    ...(sendPickerCancel === undefined ? {} : { sendPickerCancel }),
  });

  // Per proxy lease: one busy proxy's polls never stand in for another's.
  const agentStatus = makeAgentStatusThrottle(AGENT_STATUS_MAX_SKIP_MS);
  const executeSshOwnerAgentProxy = async (
    operation: SshOwnerAgentProxyOperation,
    beforeDispatch?: () => void,
  ) => {
    const key = "lease" in operation ? Buffer.from(operation.lease).toString("hex") : "";
    const status = operation.kind === "proofAgentProxyStatus";
    if (status && !closed && agentStatus.skip(key, queue.busy())) return;
    if (operation.kind === "closeSshOwnerAgentProxy") agentStatus.forget(key);
    // A close waits its turn only up to its own deadline, refused typed `ownerBusy`.
    const options: SessionQueueRunOptions | undefined =
      operation.kind === "closeSshOwnerAgentProxy"
        ? { waitMs: operation.timeoutMs, expiredCode: "ownerBusy" }
        : undefined;
    try {
      const outcome = await execute(operation, beforeDispatch, options);
      if (outcome.kind !== "proofAgentProxy") return invalidProtocol();
      // A lease reported closed has no further polls to pace.
      if (outcome.value.closed) agentStatus.forget(key);
      return outcome.value;
    } catch (error) {
      if (status) agentStatus.forget(key);
      throw error;
    }
  };
  const trust = async (operation: SshOwnerClientOperation) => {
    const outcome = await execute(operation);
    return outcome.kind === "trust" ? outcome.value : invalidProtocol();
  };
  const transition = async (kind: "connect" | "disconnect") => {
    const outcome = await execute({ kind });
    return outcome.kind === "connection" ? outcome.value : invalidProtocol();
  };

  const stopAdmission = async () => {
    closed = true;
    queue.close();
    connections.stop();
    await queue.active()?.catch(() => undefined);
  };
  const generation = () => {
    if (!defaultTarget) throw new SshOwnerClientOwnerError("invalidOperands");
    return defaultTarget.generation;
  };
  const trackedGit = makeSshOwnerTrackedGitClient(targetId ?? "", () => generation(), execute);
  const owner: SshOwnerClientOwner = {
    get trackedGitTargetGeneration() {
      return trackedGit.trackedGitTargetGeneration;
    },
    receiveTrackedPush: trackedGit.receiveTrackedPush,
    get ownerEpoch() {
      return Uint8Array.from(ownerEpoch);
    },
    get multiTarget() {
      return ownerMultiTarget;
    },
    get targetGeneration() {
      return Uint8Array.from(generation());
    },
    get aliasDescriptor() {
      return aliasDescriptor && Uint8Array.from(aliasDescriptor);
    },
    get capabilities() {
      return ownerCapabilities;
    },
    get hydratedStorage() {
      return hydrated(defaultTarget?.snapshot);
    },
    ...(reconciliation === undefined ? {} : { reconciliation }),
    ...(acknowledgedSnapshot === undefined ? {} : { acknowledgedSnapshot }),
    onLost(listener: () => void) {
      if (failed) {
        listener();
        return () => {};
      }
      failListeners.add(listener);
      const off = onLost?.(listener) ?? (() => {});
      return () => {
        failListeners.delete(listener);
        off();
      };
    },
    bindTarget,
    ...makeSshOwnerClientTrustMethods(trust),
    ...makeSshOwnerClientListClient(targetId ?? "", execute, sendPickerCancel),
    ...makeSshOwnerClientAliasClient(execute),
    ...makeSshOwnerClientWorkspaceClient(targetId ?? "", execute, sendPickerCancel),
    ...makeSshOwnerClientDeploymentClient(targetId ?? "", execute),
    connect: () => transition("connect"),
    disconnect: () => transition("disconnect"),
    ...makeSshOwnerClientTerminalClient(execute, () => ({
      ownerEpoch: Uint8Array.from(ownerEpoch),
      targetGeneration: Uint8Array.from(generation()),
    })),
    peerProduction: makeSshOwnerClientPeerProductionClient(executeOwnerWide),
    shutdownOwner: ownerWide.makeOwnerShutdown(executeOwnerWide),
    listTrustedTargets: ownerWide.makeListTrustedTargets(executeOwnerWide),
    proxyApprovals: makeSshOwnerClientProxyApprovalClient(executeOwnerWide),
    async unlockSyntheticPosixPassword() {
      const outcome = await execute({ kind: "unlockSyntheticPosixPassword" });
      if (outcome.kind !== "proofSyntheticPosixPasswordUnlocked") return invalidProtocol();
    },
    ...makeSshOwnerClientHealthClient(
      targetId ?? "",
      (beforeDispatch) => execute({ kind: "proofSampleHealth" }, beforeDispatch),
      sendPickerCancel,
    ),
    async close() {
      await stopAdmission();
      await pipe.close();
    },
  };
  return {
    owner,
    bindTarget,
    stopAdmission,
    executeSshOwnerAgentProxy,
    /** Generic owner exchange for compositions that need a production-proxy client. */
    executeSshOwnerOperation: execute,
    opencodeBinding: () => ({
      ownerEpoch: Uint8Array.from(ownerEpoch),
      targetGeneration: Uint8Array.from(generation()),
    }),
    probeSshOwnerProvider: makeSshOwnerProviderProbe(targetId ?? "", execute),
    executeAgentAction: makeSshOwnerClientAgentActionClient(targetId ?? "", execute),
  };
}
