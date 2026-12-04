import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import {
  resolveLocalWorkspaceWatchAgentBinary,
  verifyLocalWorkspaceWatchAgentBinary,
} from "../remote-agent/localWorkspaceWatchAgent.binary.ts";

import type {
  TransferPublished,
  TransferSnapshot,
  TransferWarning,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { openLocalTransferLane } from "./transferLane.ts";
import { TransferManagerScheduler } from "./transferManager.scheduler.ts";
import { reduceTransferJob, type TransferJobTransition } from "./transferJob.state.ts";
import { TransferProgressTracker } from "./transferProgress.ts";
import type { TransferExecutionOptions } from "./transferExecution.ts";
import { runTransferExecution } from "./transferExecution.ts";
import { makeResolvedTransferSpec } from "./transferResolvedSpec.ts";

/**
 * Opt in with BIGBUD_TEST_TRANSFER_TARGET={"profile":"debian13|alpine","agentBinary":"/absolute/path/bigbud-remote-agent","workspaceRoot":"/absolute/disposable/workspace"}.
 * The test launches the agent and opens its workspace on this same host; it does not use SSH or
 * qualify a different machine. The selected profile is checked against /etc/os-release. Debian 13
 * requires strace evidence gathered by the operator. Alpine needs BusyBox-only PATH, no rsync, and
 * /proc mounted. Only a unique child directory is written and removed per test. Full-disk testing
 * additionally requires a dedicated 64 MiB tmpfs.
 */
export interface TransferTargetConfig {
  readonly profile: "debian13" | "alpine";
  readonly agentBinary: string;
  readonly workspaceRoot: string;
}

export const targetConfig: TransferTargetConfig | undefined = (() => {
  const raw = process.env.BIGBUD_TEST_TRANSFER_TARGET;
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<TransferTargetConfig>;
    if (
      (value.profile !== "debian13" && value.profile !== "alpine") ||
      typeof value.agentBinary !== "string" ||
      !isAbsolute(value.agentBinary) ||
      typeof value.workspaceRoot !== "string" ||
      !isAbsolute(value.workspaceRoot)
    )
      return undefined;
    return value as TransferTargetConfig;
  } catch {
    return undefined;
  }
})();

export const targetSkipReason = targetConfig
  ? undefined
  : "Set BIGBUD_TEST_TRANSFER_TARGET to a Debian 13 or Alpine target descriptor.";

export async function makeLiveTransfer(
  direction: "upload" | "download" = "upload",
  sourceName = "payload",
  localProcess = false,
  workspaceRoot?: string,
) {
  const localRoot =
    localProcess && !workspaceRoot
      ? await mkdtemp(join(tmpdir(), "bigbud-local-agent-root-"))
      : undefined;
  const target = localProcess
    ? {
        agentBinary: await localAgentBinary(),
        workspaceRoot: workspaceRoot ?? localRoot!,
      }
    : targetConfig;
  if (!target) throw new Error(targetSkipReason);
  if (!localProcess && targetConfig) await assertTargetProfile(targetConfig.profile);
  const agentBinary = await realpath(target.agentBinary);
  verifyLocalWorkspaceWatchAgentBinary(agentBinary, process.platform, process.arch);
  const workspaceParent = await realpath(target.workspaceRoot);
  const transferId = randomBytes(16).toString("hex");
  const root = join(workspaceParent, `.bigbud-m3-${transferId}`);
  await mkdir(root, { mode: 0o700 });
  if (direction === "upload") await mkdir(join(root, "received"));
  const local = await realpath(await mkdtemp(join(tmpdir(), "bigbud-live-transfer-")));
  if (direction === "download") await mkdir(join(local, "downloaded"));
  const spec = makeResolvedTransferSpec({
    transferId,
    direction,
    kind: "agent",
    sources:
      direction === "upload"
        ? [{ kind: "local", paths: [join(local, sourceName)] }]
        : [
            {
              kind: "workspace",
              executionTargetId: "live-agent",
              workspaceRoot: root,
              relativePaths:
                direction === "download" && sourceName.includes("/") ? [sourceName] : ["payload"],
            },
          ],
    destination:
      direction === "upload"
        ? {
            kind: "workspace",
            executionTargetId: "live-agent",
            workspaceRoot: root,
            relativePaths: ["received"],
          }
        : { kind: "local", paths: [join(local, "downloaded")] },
    placement: "tree",
  });
  const proxy = {
    openDedicated: async () => {
      const connection = RemoteAgentConnection.local({
        binaryPath: agentBinary,
        args: ["--ephemeral"],
      });
      try {
        const hello = await connection.handshake();
        return {
          connection,
          hello,
          close: async () => connection.gracefulClose(),
        };
      } catch (error) {
        await connection.gracefulClose().catch(() => undefined);
        throw error;
      }
    },
  };
  const states = new Map<string, TransferSnapshot>();
  const trackers = new Map<string, TransferProgressTracker>();
  const transitionState = new Map<string, TransferJobTransition>();
  let execution: TransferExecutionOptions | undefined;
  let lastExecutionFailure: string | undefined;
  let executionsStarted = 0;
  const completedExecutions = new Set<number>();
  const executionWaiters = new Map<number, Set<() => void>>();
  const waitForExecution = (runNumber: number) => {
    if (runNumber <= 0 || completedExecutions.has(runNumber)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let waiters = executionWaiters.get(runNumber);
      if (!waiters) executionWaiters.set(runNumber, (waiters = new Set()));
      waiters.add(resolve);
    });
  };
  const manager = new TransferManagerScheduler({
    create: async (resolved) => {
      const snapshot: TransferSnapshot = {
        transferId: resolved.transferId,
        state: "queued",
        bytesDone: 0,
        bytesTotal: 0,
        filesDone: 0,
        filesTotal: 0,
        savedByDelta: 0,
        warnings: [],
        published: [],
      };
      states.set(resolved.transferId, snapshot);
      trackers.set(resolved.transferId, new TransferProgressTracker(snapshot));
      transitionState.set(resolved.transferId, { state: "queued" });
      return snapshot;
    },
    list: async () => [...states.values()],
    listJobs: async () => [],
    listCleanup: async () => [],
    transition: async (id, event) => {
      const previous = transitionState.get(id) ?? { state: "queued" as const };
      const next = reduceTransferJob(previous, event);
      transitionState.set(id, next);
      const snapshot = states.get(id)!;
      const updated = {
        ...snapshot,
        state: next.state,
        ...(next.reason ? { reason: next.reason } : { reason: undefined }),
      };
      states.set(id, updated);
      trackers.get(id)?.replace(updated);
      return next;
    },
    progress: async (id, sample) => {
      const tracker = trackers.get(id);
      if (!tracker) throw new Error(`Missing progress tracker for transfer ${id}.`);
      const update = tracker.update(sample);
      states.set(id, update.snapshot);
      return update.snapshot;
    },
    saveResults: async (
      id,
      published: ReadonlyArray<TransferPublished>,
      warnings: ReadonlyArray<TransferWarning>,
    ) => {
      const snapshot = states.get(id);
      if (!snapshot) throw new Error(`Missing snapshot for transfer ${id}.`);
      const updated = { ...snapshot, published: [...published], warnings: [...warnings] };
      states.set(id, updated);
      trackers.get(id)?.replace(updated);
    },
    enqueueCleanup: async () => undefined,
    removeCleanup: async () => undefined,
    execute: async (options) => {
      execution = options;
      const runNumber = ++executionsStarted;
      try {
        await runTransferExecution({
          ...options,
          proxy,
          laneFactory: {
            local: () => openLocalTransferLane(agentBinary),
            remote: async () => {
              const lane = await openLocalTransferLane(agentBinary);
              return lane;
            },
          },
        });
      } catch (error) {
        lastExecutionFailure =
          error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        throw error;
      } finally {
        completedExecutions.add(runNumber);
        for (const resolve of executionWaiters.get(runNumber) ?? []) resolve();
        executionWaiters.delete(runNumber);
      }
    },
  });
  return {
    root,
    local,
    spec,
    proxy,
    manager,
    execution: () => execution,
    executionFailure: () => lastExecutionFailure,
    executionRuns: () => executionsStarted,
    waitForExecution: (runNumber = executionsStarted) => waitForExecution(runNumber),
    snapshot: async () => states.get(transferId),
    read: (path: string) => readFile(path),
    write: (path: string, bytes: Uint8Array) => writeFile(path, bytes),
    mkdir: (path: string) => mkdir(path, { recursive: true }),
    close: async () => {
      manager.dispose();
      await rm(local, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
      if (localRoot) await rm(localRoot, { recursive: true, force: true });
    },
  };
}

export async function waitForLiveTransfer(
  live: Awaited<ReturnType<typeof makeLiveTransfer>>,
  predicate: (snapshot: TransferSnapshot | undefined) => boolean,
  timeoutMs = 60_000,
): Promise<TransferSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let last: TransferSnapshot | undefined;
  while (Date.now() < deadline) {
    last = await live.snapshot();
    if (predicate(last) && last) return last;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `Timed out waiting for live transfer condition (state=${last?.state ?? "missing"}, reason=${last?.reason ?? "none"}, bytes=${last?.bytesDone ?? 0}/${last?.bytesTotal ?? 0}, lastExecutionFailure=${live.executionFailure() ?? "none"}).`,
  );
}

async function assertTargetProfile(profile: TransferTargetConfig["profile"]): Promise<void> {
  if (process.platform !== "linux") {
    throw new Error(
      `The ${profile} M3 profile must run on its Linux target host, not ${process.platform}.`,
    );
  }
  const release = await readFile("/etc/os-release", "utf8");
  const values = new Map<string, string>();
  for (const line of release.split(/\r?\n/u)) {
    const separator = line.indexOf("=");
    if (separator >= 0) {
      values.set(line.slice(0, separator), line.slice(separator + 1).replace(/^['"]|['"]$/gu, ""));
    }
  }
  const matches =
    profile === "debian13"
      ? values.get("ID") === "debian" && values.get("VERSION_ID") === "13"
      : values.get("ID") === "alpine";
  if (!matches) {
    throw new Error(
      `Configured M3 profile ${profile} does not match /etc/os-release (${values.get("PRETTY_NAME") ?? "unknown Linux"}).`,
    );
  }
}

async function localAgentBinary(): Promise<string> {
  return resolveLocalWorkspaceWatchAgentBinary();
}
