import { randomBytes } from "node:crypto";
import { access, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { resolveLocalWorkspaceWatchAgentBinary } from "../remote-agent/localWorkspaceWatchAgent.binary.ts";

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { openLocalTransferLane } from "./transferLane.ts";
import { TransferManagerScheduler } from "./transferManager.scheduler.ts";
import type { TransferExecutionOptions } from "./transferExecution.ts";
import { runTransferExecution } from "./transferExecution.ts";
import { makeResolvedTransferSpec } from "./transferResolvedSpec.ts";

/**
 * Opt in with BIGBUD_TEST_TRANSFER_TARGET={"profile":"debian13|alpine","agentBinary":"/absolute/path/bigbud-remote-agent","workspaceRoot":"/absolute/disposable/workspace"}.
 * Debian 13 requires strace (`strace -f -e execve`) and a freshly built Rust agent. Alpine requires
 * a container with BusyBox-only PATH, no rsync, `/proc` mounted, and the same agent binary. Never
 * point workspaceRoot at valuable data; full-disk qualification needs a dedicated 64 MiB tmpfs.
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
  const root = await realpath(target.workspaceRoot);
  const local = await realpath(await mkdtemp(join(tmpdir(), "bigbud-live-transfer-")));
  const transferId = randomBytes(16).toString("hex");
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
        binaryPath: target.agentBinary,
        args: ["--ephemeral"],
      });
      const hello = await connection.handshake();
      return {
        connection,
        hello,
        close: async () => connection.gracefulClose(),
      };
    },
  };
  const states = new Map<string, TransferSnapshot>();
  const transitionState = new Map<string, { state: TransferSnapshot["state"] }>();
  let execution: TransferExecutionOptions | undefined;
  let finishExecution!: () => void;
  const executionFinished = new Promise<void>((resolve) => {
    finishExecution = resolve;
  });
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
      transitionState.set(resolved.transferId, { state: "queued" });
      return snapshot;
    },
    list: async () => [...states.values()],
    listJobs: async () => [],
    listCleanup: async () => [],
    transition: async (id, event) => {
      const previous = transitionState.get(id) ?? { state: "queued" as const };
      const next = (await import("./transferJob.state.ts")).reduceTransferJob(previous, event);
      transitionState.set(id, next);
      const snapshot = states.get(id)!;
      states.set(id, {
        ...snapshot,
        state: next.state,
        ...(next.reason ? { reason: next.reason } : {}),
      });
      return next;
    },
    progress: async (id) => states.get(id)!,
    saveResults: async (id, published) => {
      const snapshot = states.get(id)!;
      states.set(id, { ...snapshot, state: "done", published: [...published] });
    },
    enqueueCleanup: async () => undefined,
    removeCleanup: async () => undefined,
    execute: async (options) => {
      execution = options;
      try {
        await runTransferExecution({
          ...options,
          proxy,
          laneFactory: {
            local: () => openLocalTransferLane(target.agentBinary),
            remote: async () => {
              const lane = await openLocalTransferLane(target.agentBinary);
              return lane;
            },
          },
        });
      } finally {
        finishExecution();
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
    waitForExecution: () => executionFinished,
    snapshot: async () => states.get(transferId),
    read: (path: string) => readFile(path),
    write: (path: string, bytes: Uint8Array) => writeFile(path, bytes),
    mkdir: (path: string) => mkdir(path, { recursive: true }),
    close: async () => {
      manager.dispose();
      await rm(local, { recursive: true, force: true });
      if (localRoot) await rm(localRoot, { recursive: true, force: true });
    },
  };
}

async function localAgentBinary(): Promise<string> {
  const releaseBinary = join(process.cwd(), "target/release/bigbud-remote-agent");
  try {
    await access(releaseBinary);
    return releaseBinary;
  } catch {
    return resolveLocalWorkspaceWatchAgentBinary();
  }
}
