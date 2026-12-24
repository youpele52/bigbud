import { isDeepStrictEqual } from "node:util";
import { descriptorServesTarget } from "../ssh/sshOwnerProductionTargets.ts";
import { verifyTerminalHelper } from "../terminal-host/terminalHelper.protocol.ts";
import { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import { openBoundAgentProxy } from "./remoteAgentConnection.owner.production.ts";
import {
  makeRemoteAgentOwnerExec,
  type RemoteAgentOwnerControlDependencies,
} from "./remoteAgentControl.owner.ts";
import { remoteAgentOwnerSelection } from "./remoteAgentControl.selection.ts";
import { parseRemoteAgentRegistry } from "./remoteAgentInstall.registry.ts";
import { assertRemoteAgentRuntimeHello } from "./remoteAgentCompatibility.ts";
import { runWithAbortableDeadline } from "../provider/RequestDeadline.ts";
import { isDirectSshExecutionTarget } from "./remoteAgentTransport.ts";
import {
  remoteAgentBuildId,
  remoteAgentRuntimeEqual,
  validateRemoteAgentRuntime,
  type RemoteAgentRuntime,
} from "./remoteAgentRuntime.ts";

interface TerminalHelperInput {
  readonly executionTargetId: string;
  readonly runtime?: RemoteAgentRuntime | undefined;
  readonly expectedEpoch?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly start?: "setup" | "enabled-pane" | undefined;
  readonly timeoutMs?: number | undefined;
}

const refused = () =>
  new Error("Persistent terminal unavailable. Check the installed helper and SSH connection.");

/** A dedicated connection, never pooled with a full agent or a scoped file lease. No startup or repair. */
export async function connectProductionTerminalHelper(
  input: TerminalHelperInput,
  dependencies: RemoteAgentOwnerControlDependencies = remoteAgentOwnerSelection(),
) {
  const { executionTargetId: id, timeoutMs = 15_000 } = input;
  if (
    !isDirectSshExecutionTarget(id) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 60_000
  )
    throw refused();
  return runWithAbortableDeadline({
    operation: "Terminal helper connection",
    timeoutMs,
    ...(input.signal ? { signal: input.signal } : {}),
    run: (signal) => acquireHelper(input, dependencies, signal),
  });
}

async function acquireHelper(
  { executionTargetId: id, expectedEpoch, runtime: requested, start }: TerminalHelperInput,
  dependencies: RemoteAgentOwnerControlDependencies,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const live = dependencies.owner();
  if (!live || !live.handle.capabilities?.has("terminal.helperLease")) throw refused();
  if (start && (expectedEpoch !== undefined || (start === "setup") !== Boolean(requested)))
    throw refused();
  const ownerEpoch = Buffer.from(live.handle.ownerEpoch);
  const current = () =>
    dependencies.owner() === live &&
    live.handle.state() === "open" &&
    ownerEpoch.length > 0 &&
    ownerEpoch.equals(live.handle.ownerEpoch) &&
    live.handle.capabilities?.has("terminal.helperLease") === true;
  if (!current()) throw refused();
  const pinned = requested ? validateRemoteAgentRuntime(requested) : undefined;
  if (pinned && pinned.origin !== "managed") throw refused();
  const descriptor = structuredClone(await live.descriptorFor(id));
  if (!descriptorServesTarget(descriptor, id) || !current()) throw refused();
  signal.throwIfAborted();
  const boundOwner = { ...live, descriptorFor: async () => descriptor };
  const { stdout } = await makeRemoteAgentOwnerExec(
    { ...dependencies, owner: () => (current() ? boundOwner : undefined) },
    id,
  )({ kind: "readOnlyStatus" });
  const registry = parseRemoteAgentRegistry(stdout);
  // The workspace current/pending selectors never change on terminal setup.
  const ready = registry.stages.find(
    (stage) => stage.id === "terminal-ready" && stage.phase === "published",
  );
  const buildId = pinned ? remoteAgentBuildId(pinned) : (ready?.buildId ?? registry.current);
  const ensureRunning = start === "setup" || (start === "enabled-pane" && !!ready);
  if (ensureRunning && !live.handle.capabilities?.has("terminal.helperStart")) throw refused();
  const staged = registry.stages.some(
    (stage) =>
      stage.buildId === buildId &&
      stage.phase === "published" &&
      (stage.id === "terminal-ready" ||
        stage.id === `terminal-${registry.builds.find((b) => b.id === buildId)?.runtime.sha256}`),
  );
  const build = registry.builds.find((candidate) => candidate.id === buildId);
  if (
    registry.removal ||
    !build?.authenticated ||
    (build.health !== "healthy" &&
      !(
        build.health === "staged" &&
        staged &&
        (ensureRunning || !!expectedEpoch || ready?.buildId === buildId)
      )) ||
    build.binary !== "present" ||
    build.runtime.origin !== "managed" ||
    (pinned && !remoteAgentRuntimeEqual(pinned, build.runtime)) ||
    registry.retirementReservations.some(
      (entry) => entry.buildId === buildId && entry.phase !== "failed",
    )
  )
    throw refused();
  const runtime = validateRemoteAgentRuntime(build.runtime);
  const checkTarget = async () => {
    signal.throwIfAborted();
    if (!current() || !isDeepStrictEqual(descriptor, await live.descriptorFor(id)) || !current())
      throw refused();
    signal.throwIfAborted();
  };
  await checkTarget();
  const bound = live.handle.target(descriptor, { signal: undefined });
  const connection = await RemoteAgentConnection.ssh({
    executionTargetId: id,
    runtime,
    signal,
    owner: {
      openAgentProxy: async (target, acquisitionSignal) => {
        if (
          target.executionTargetId !== id ||
          !remoteAgentRuntimeEqual(runtime, target.runtime) ||
          !current()
        )
          throw refused();
        return openBoundAgentProxy(
          { mode: "terminal", bound, ...(ensureRunning ? { ensureRunning: true } : {}) },
          runtime,
          acquisitionSignal,
        );
      },
    },
  });
  // The handshake itself uses a frame waiter without a deadline. Closing this
  // lease rejects that waiter, but never kills the independent terminal owner.
  const abort = () => connection.close();
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const hello = await connection.handshake();
    verifyTerminalHelper(hello, expectedEpoch);
    assertRemoteAgentRuntimeHello(runtime, hello);
    // The full agent's legacy version alias predates the helper role.
    if (hello.agentVersion !== runtime.version) throw refused();
    await checkTarget();
    return { connection, hello, runtime };
  } catch (error) {
    await connection.closeConfirmed();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
