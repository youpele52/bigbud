import { describe, expect, it, vi } from "vitest";

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { reduceTransferJob, type TransferJobTransition } from "./transferJob.state.ts";
import { TransferManagerScheduler } from "./transferManager.scheduler.ts";
import { disposeTransferScheduler, isFatal } from "./transferManager.scheduler.helpers.ts";
import { DirectSshTransferError } from "./directSsh/errors.ts";
import { publishSshRuntimePhase } from "../ssh/sshConnectionStates.ts";
import type { TransferExecutionRow } from "./transferJournal.ts";
import type { TransferExecutionOptions } from "./transferExecution.ts";
import { makeResolvedTransferSpec } from "./transferResolvedSpec.ts";

const transferId = "44".repeat(16);
const spec = makeResolvedTransferSpec({
  transferId,
  direction: "upload",
  kind: "agent",
  sources: [{ kind: "local", paths: ["/tmp/source.txt"] }],
  destination: {
    kind: "workspace",
    executionTargetId: "target-a",
    workspaceRoot: "/workspace",
    relativePaths: ["destination"],
  },
  placement: "tree",
});
const proxy = { openDedicated: vi.fn() };
const directSpec = makeResolvedTransferSpec({ ...spec, kind: "directSsh" });
const snapshot = (
  state: TransferSnapshot["state"] = "queued",
  reason?: string,
): TransferSnapshot => ({
  transferId,
  state,
  ...(reason ? { reason } : {}),
  bytesDone: 0,
  bytesTotal: 0,
  filesDone: 0,
  filesTotal: 0,
  savedByDelta: 0,
  warnings: [],
  published: [],
});
const row: TransferExecutionRow = {
  transferId,
  direction: "upload",
  kind: "agent",
  state: "paused",
  sourceTargetId: null,
  sourceRoot: "/tmp",
  sourcePaths: ["/tmp/source.txt"],
  destinationTargetId: "target-a",
  destinationRoot: "/workspace",
  destinationRelative: "destination",
  placement: "tree",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};

function harness(
  options: {
    readonly execute?: (signal: AbortSignal) => Promise<void>;
    readonly rows?: ReadonlyArray<TransferExecutionRow>;
    readonly initial?: TransferSnapshot;
    readonly cleanup?: ReadonlyArray<string>;
    readonly cleanupStage?: (id: string) => Promise<boolean>;
  } = {},
) {
  const states = new Map<string, TransferSnapshot>([[transferId, options.initial ?? snapshot()]]);
  const transitionState = new Map<string, TransferJobTransition>([
    [
      transferId,
      {
        state: options.initial?.state ?? "queued",
        ...(options.initial?.reason ? { reason: options.initial.reason } : {}),
      },
    ],
  ]);
  const events: string[] = [];
  const cleanupRows = new Set(options.cleanup ?? []);
  let runs = 0;
  const executionOptions: TransferExecutionOptions[] = [];
  const manager = new TransferManagerScheduler({
    create: async () => {
      states.set(transferId, snapshot());
      return states.get(transferId)!;
    },
    list: async () => [...states.values()],
    listJobs: async () => [...(options.rows ?? [row])],
    listCleanup: async () => [...cleanupRows],
    transition: async (id, event) => {
      events.push(event.type);
      const current = transitionState.get(id) ?? { state: states.get(id)?.state ?? "queued" };
      const next = reduceTransferJob(current, event);
      transitionState.set(id, next);
      const previous = states.get(id) ?? snapshot();
      states.set(id, {
        ...previous,
        state: next.state,
        ...(next.reason ? { reason: next.reason } : {}),
      });
      return next;
    },
    progress: async () => states.get(transferId)!,
    saveResults: async () => undefined,
    enqueueCleanup: async (_target, id) => {
      events.push("cleanup:queue");
      cleanupRows.add(id);
    },
    removeCleanup: async (_target, id) => {
      events.push("cleanup:remove");
      cleanupRows.delete(id);
    },
    ...(options.cleanupStage
      ? { cleanupStage: async (job: typeof spec) => options.cleanupStage!(job.transferId) }
      : {}),
    execute: async (execution) => {
      executionOptions.push(execution);
      runs += 1;
      if (options.execute) return options.execute(execution.signal!);
      return Promise.resolve();
    },
  });
  return { manager, events, cleanupRows, runs: () => runs, states, executionOptions };
}

const abortable = (signal: AbortSignal) =>
  new Promise<void>((_resolve, reject) => {
    const abort = () => reject(new Error("lane interrupted"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });

describe("TransferManagerScheduler", () => {
  it("aborts active controllers held in the transfer map during disposal", () => {
    const controller = new AbortController();
    disposeTransferScheduler({
      stopConnectionSubscription: undefined,
      expiryTimer: undefined,
      aborts: new Map([[transferId, controller]]),
    });
    expect(controller.signal.aborted).toBe(true);
  });

  it.each(["ENOENT", "EPERM", "EACCES"])(
    "does not retry a local dropped source read failure: %s",
    async (code) => {
      const state = harness({
        execute: async () => {
          throw Object.assign(new Error("local read failed"), {
            code,
            syscall: "open",
            path: "/tmp/source.txt",
          });
        },
      });
      try {
        await state.manager.start(directSpec);
        await vi.waitFor(() => expect(state.states.get(transferId)?.state).toBe("failed"));
        expect(state.states.get(transferId)?.reason).toMatch(/drop it again/i);
        expect(state.runs()).toBe(1);
      } finally {
        state.manager.dispose();
      }
    },
  );

  it("retries unknown Direct SSH outcomes for status reconciliation", () => {
    expect(isFatal(new DirectSshTransferError("DIRECT_SSH_TOO_LARGE", "Install the agent."))).toBe(
      true,
    );
    expect(
      isFatal(new DirectSshTransferError("DIRECT_SSH_OUTCOME_UNKNOWN", "Commit is unknown.")),
    ).toBe(false);
  });

  it("removes terminal owned stages without touching active job stages", async () => {
    const cleanupStage = vi.fn(async () => true);
    const terminal = harness({
      initial: snapshot("done"),
      cleanup: [transferId],
      cleanupStage,
    });
    try {
      await terminal.manager.removeOwnedFiles("target-a", proxy as never);
      expect(cleanupStage).toHaveBeenCalledOnce();
      expect(terminal.cleanupRows.size).toBe(0);
    } finally {
      terminal.manager.dispose();
    }

    const activeCleanup = vi.fn(async () => true);
    const active = harness({ cleanup: [transferId], cleanupStage: activeCleanup });
    try {
      await active.manager.removeOwnedFiles("target-a", proxy as never);
      expect(activeCleanup).not.toHaveBeenCalled();
      expect(active.cleanupRows.has(transferId)).toBe(true);
    } finally {
      active.manager.dispose();
    }
  });
  it("runs Direct SSH lifecycle without attaching an agent proxy or queuing agent cleanup", async () => {
    const directRow = { ...row, kind: "directSsh" as const };
    const state = harness({ rows: [directRow] });
    try {
      await state.manager.start(directSpec);
      await vi.waitFor(() => expect(state.runs()).toBe(1));
      expect(state.executionOptions[0]?.spec.kind).toBe("directSsh");
      expect(state.executionOptions[0]?.proxy).toBeUndefined();
      await state.manager.pause(transferId);
      await state.manager.resume(transferId);
      await vi.waitFor(() => expect(state.runs()).toBe(2));
      await state.manager.cancel(transferId);
      expect(state.events).not.toContain("cleanup:queue");
    } finally {
      state.manager.dispose();
    }
  });

  it("persists pause/resume/cancel and queues cleanup if the receiver lane is unavailable", async () => {
    const state = harness({ execute: abortable });
    await state.manager.start(spec, proxy);
    await vi.waitFor(() => expect(state.runs()).toBe(1));
    await state.manager.pause(transferId);
    await state.manager.resume(transferId, proxy);
    await vi.waitFor(() => expect(state.runs()).toBe(2));
    await state.manager.cancel(transferId, proxy);
    await vi.waitFor(() => expect(state.states.get(transferId)?.state).toBe("cancelled"));
    expect(state.events).toContain("pause");
    expect(state.events).toContain("resume");
    expect(state.events).toContain("cancel");
    expect(state.events).toContain("cancelAcknowledged");
    expect(state.events).toContain("cleanup:queue");
  });

  it("applies bulk pause, resume, and cancel to eligible non-terminal jobs", async () => {
    const state = harness({ execute: abortable });
    await state.manager.start(spec, proxy);
    await vi.waitFor(() => expect(state.runs()).toBe(1));
    await state.manager.pauseAll();
    expect(state.states.get(transferId)?.state).toBe("paused");
    await state.manager.resumeAll(proxy);
    await vi.waitFor(() => expect(state.runs()).toBe(2));
    await state.manager.cancelAll(proxy);
    await vi.waitFor(() => expect(state.states.get(transferId)?.state).toBe("cancelled"));
  });

  it("expires an interrupted paused job after its durable expiry deadline", async () => {
    const expiredRow = { ...row, expiresAt: new Date(Date.now() - 1_000).toISOString() };
    const state = harness({ initial: snapshot("paused", "interrupted"), rows: [expiredRow] });
    await state.manager.expire();
    expect(state.states.get(transferId)?.state).toBe("expired");
    expect(state.events).toContain("expired");
  });

  it("recovers Direct SSH work on target reconnect without an agent proxy", async () => {
    const state = harness({
      initial: snapshot("paused", "interrupted"),
      rows: [{ ...row, kind: "directSsh" }],
    });
    await state.manager.targetConnected("target-a");
    await vi.waitFor(() => expect(state.runs()).toBe(1));
    expect(state.executionOptions[0]?.spec.kind).toBe("directSsh");
    expect(state.executionOptions[0]?.proxy).toBeUndefined();
  });

  it("recovers an already-connected target from the initial subscription snapshot", async () => {
    const id = "target-present-at-startup";
    publishSshRuntimePhase(id, { phase: "connected" });
    const state = harness({
      initial: snapshot("paused", "interrupted"),
      rows: [{ ...row, destinationTargetId: id }],
    });
    try {
      state.manager.attachProxy(proxy);
      await vi.waitFor(() => expect(state.runs()).toBe(1));
    } finally {
      state.manager.dispose();
      publishSshRuntimePhase(id, { phase: "disconnected" });
    }
  });

  it("reconciles an uncertain commit once on reconnect without replaying the upload", async () => {
    const state = harness({ initial: snapshot("outcomeUnknown"), execute: abortable });
    try {
      await state.manager.targetConnected("target-a", proxy);
      await state.manager.targetConnected("target-a", proxy);
      await vi.waitFor(() => expect(state.runs()).toBe(1));
      expect(state.executionOptions[0]).toMatchObject({ resume: true, reconcileUnknown: true });
      expect(state.events).not.toContain("resume");
    } finally {
      state.manager.dispose();
    }
  });

  it("recovers an interrupted job on target reconnect and drains its exact cleanup row", async () => {
    const cleanupStage = vi.fn(async () => true);
    const initial = snapshot("paused", "interrupted");
    const state = harness({
      initial,
      rows: [row],
      cleanup: [transferId],
      cleanupStage,
    });
    await state.manager.targetConnected("target-a", proxy);
    await vi.waitFor(() => expect(state.runs()).toBe(1));
    expect(cleanupStage).toHaveBeenCalledOnce();
    expect(state.events).toContain("cleanup:remove");
    expect(state.events).toContain("resume");
  });
});
