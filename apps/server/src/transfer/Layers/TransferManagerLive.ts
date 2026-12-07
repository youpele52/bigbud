import { Effect, Layer } from "effect";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { coldStartEvent } from "../transferManager.recovery.ts";

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import {
  createTransferJob,
  enqueueTransferCleanup,
  listTransferCleanup,
  getTransferPublicationRow,
  listTransferExecutionRows,
  listTransferSnapshots,
  removeTransferCleanup,
  TransferJournalError,
  updateTransferSnapshot,
  type TransferExecutionRow,
} from "../transferJournal.ts";
import { reduceTransferJob, type TransferJobTransition } from "../transferJob.state.ts";
import { TransferManager, type TransferManagerShape } from "../TransferManager.ts";
import { TransferProgressTracker } from "../transferProgress.ts";
import { resolvedSpecToJob } from "../transferResolvedSpec.job.ts";
import { TransferManagerScheduler } from "../transferManager.scheduler.ts";
import { RemoteAgentTransferProxy } from "../../remote-agent/remoteAgentTransferProxy.ts";
import { runDirectSshExecution } from "../directSsh/execution.ts";
import { runTransferExecution } from "../transferExecution.ts";
import { makeDirectSshUploadSchedulerDependencies } from "../transferManager.directSshRecovery.ts";

const now = () => new Date().toISOString();
const emptySnapshot = (transferId: string): TransferSnapshot => ({
  transferId,
  state: "queued",
  bytesDone: 0,
  bytesTotal: 0,
  filesDone: 0,
  filesTotal: 0,
  savedByDelta: 0,
  warnings: [],
  published: [],
  activeFiles: [],
});

const makeTransferManager = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const transitions = new Map<string, TransferJobTransition>();
  const progress = new Map<string, TransferProgressTracker>();
  const subscribers = new Map<string, Set<(snapshot: TransferSnapshot) => void>>();
  const allSubscribers = new Set<(snapshot: TransferSnapshot) => void>();
  const executionMetadata = new Map<
    string,
    {
      readonly direction: "upload" | "download";
      readonly kind?: "agent" | "directSsh" | "browserUpload";
      readonly executionTargetId?: string;
    }
  >();
  const exposeExecutionMetadata = (snapshot: TransferSnapshot): TransferSnapshot => {
    const metadata = executionMetadata.get(snapshot.transferId);
    return metadata ? { ...snapshot, ...metadata } : snapshot;
  };
  const registerExecutionMetadata = (
    row: Pick<
      TransferExecutionRow,
      "transferId" | "direction" | "kind" | "sourceTargetId" | "destinationTargetId"
    >,
  ) => {
    const executionTargetId =
      row.direction === "upload" ? row.destinationTargetId : row.sourceTargetId;
    executionMetadata.set(row.transferId, {
      direction: row.direction,
      ...(row.kind === "browserDownload" ? {} : { kind: row.kind }),
      ...(executionTargetId ? { executionTargetId } : {}),
    });
  };
  const notify = (snapshot: TransferSnapshot) => {
    const exposed = exposeExecutionMetadata(snapshot);
    for (const listener of [...(subscribers.get(snapshot.transferId) ?? []), ...allSubscribers]) {
      try {
        listener(exposed);
      } catch {
        // A slow or faulty observer must not interfere with a transfer.
      }
    }
  };

  const listSnapshots = () => listTransferSnapshots(sql);
  let recovered = false;
  let execution: TransferManagerScheduler;
  let ensureRecovered: () => Effect.Effect<void, TransferJournalError>;
  const updateProgress: TransferManagerShape["updateProgress"] = (transferId, sample) =>
    Effect.gen(function* () {
      yield* ensureRecovered();
      const snapshots = yield* listSnapshots();
      const current = snapshots.find((candidate) => candidate.transferId === transferId);
      if (!current) {
        return yield* new TransferJournalError({
          message: `Transfer ${transferId} does not exist.`,
        });
      }
      let tracker = progress.get(transferId);
      if (!tracker) {
        tracker = new TransferProgressTracker(current);
        progress.set(transferId, tracker);
      }
      const update = tracker.update(sample);
      if (update.journal) yield* updateTransferSnapshot(sql, update.snapshot, now());
      if (update.publish) notify(update.snapshot);
      return update.snapshot;
    });
  const create: TransferManagerShape["create"] = (spec) =>
    Effect.gen(function* () {
      yield* ensureRecovered();
      const job = resolvedSpecToJob(spec, now());
      yield* createTransferJob(sql, job);
      registerExecutionMetadata(job);
      const snapshot = emptySnapshot(job.transferId);
      yield* updateTransferSnapshot(sql, snapshot, now());
      transitions.set(job.transferId, { state: "queued" });
      notify(snapshot);
      return exposeExecutionMetadata(snapshot);
    });

  const transition: TransferManagerShape["transition"] = (transferId, event) =>
    Effect.gen(function* () {
      const current = transitions.get(transferId);
      if (!current) {
        const snapshots = yield* listSnapshots();
        const snapshot = snapshots.find((candidate) => candidate.transferId === transferId);
        if (!snapshot) {
          return yield* new TransferJournalError({
            message: `Transfer ${transferId} does not exist.`,
          });
        }
        transitions.set(transferId, {
          state: snapshot.state,
          ...(snapshot.reason ? { reason: snapshot.reason } : {}),
        });
      }
      const before = transitions.get(transferId)!;
      const after = reduceTransferJob(before, event);
      if (after !== before) {
        const snapshots = yield* listSnapshots();
        const snapshot = snapshots.find((candidate) => candidate.transferId === transferId);
        if (!snapshot) {
          return yield* new TransferJournalError({
            message: `Transfer ${transferId} disappeared.`,
          });
        }
        const latest = progress.get(transferId)?.current() ?? snapshot;
        const completedAt =
          after.state === "done" || after.state === "doneWithWarnings" ? now() : undefined;
        const updatedAt = completedAt ?? now();
        const updated = {
          ...latest,
          state: after.state,
          ...(completedAt ? { completedAt } : {}),
          ...(after.reason ? { reason: after.reason } : { reason: undefined }),
        };
        yield* updateTransferSnapshot(sql, updated, updatedAt);
        progress.get(transferId)?.replace(updated);
        transitions.set(transferId, after);
        notify(updated);
      }
      return after;
    });

  const recoveryLock = yield* Semaphore.make(1);
  ensureRecovered = () =>
    recovered
      ? Effect.void
      : recoveryLock.withPermits(1)(
          Effect.gen(function* () {
            if (recovered) return;
            const executionRows = yield* listTransferExecutionRows(sql);
            const snapshots = new Map(
              (yield* listSnapshots()).map((item) => [item.transferId, item]),
            );
            const directTargets = new Set<string>();
            for (const row of executionRows) {
              registerExecutionMetadata(row);
              const snapshot = snapshots.get(row.transferId)!;
              transitions.set(
                row.transferId,
                snapshot.reason
                  ? { state: snapshot.state, reason: snapshot.reason }
                  : { state: snapshot.state },
              );
              const event = coldStartEvent(row, snapshot, Date.now());
              const state = event
                ? (yield* transition(row.transferId, event)).state
                : snapshot.state;
              const target = row.destinationTargetId ?? row.sourceTargetId;
              if (
                row.kind === "directSsh" &&
                target &&
                (state === "paused" || state === "cancelling")
              )
                directTargets.add(target);
            }
            recovered = true;
            const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
            yield* Effect.tryPromise({
              try: () =>
                Promise.all(
                  [...directTargets].map((targetId) =>
                    execution.targetConnected(
                      targetId,
                      proxy._tag === "Some" ? proxy.value : undefined,
                    ),
                  ),
                ).then(() => undefined),
              catch: (cause) => executionFailure("Could not recover Direct SSH transfers.", cause),
            });
          }),
        );

  const runSqlEffect = Effect.runPromiseWith(yield* Effect.services());
  execution = new TransferManagerScheduler({
    create: (spec) => runSqlEffect(create(spec)),
    list: () => runSqlEffect(listSnapshots()),
    listJobs: () => runSqlEffect(listTransferExecutionRows(sql)),
    listCleanup: (targetId) => runSqlEffect(listTransferCleanup(sql, targetId)),
    transition: (transferId, event) => runSqlEffect(transition(transferId, event)),
    progress: (transferId, sample) => runSqlEffect(updateProgress(transferId, sample)),
    saveResults: (transferId, published, warnings) =>
      runSqlEffect(saveResults(transferId, published, warnings)),
    enqueueCleanup: (targetId, transferId) =>
      runSqlEffect(enqueueTransferCleanup(sql, targetId, transferId, now())),
    removeCleanup: (targetId, transferId) =>
      runSqlEffect(removeTransferCleanup(sql, targetId, transferId)),
    ...makeDirectSshUploadSchedulerDependencies(sql, runSqlEffect, now),
    execute: (options) =>
      options.spec.kind === "directSsh"
        ? runDirectSshExecution(options)
        : runTransferExecution(options),
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => execution.dispose()));
  const executionFailure = (message: string, cause: unknown) =>
    cause instanceof TransferJournalError ? cause : new TransferJournalError({ message, cause });

  const startResolved: TransferManagerShape["startResolved"] = (spec) =>
    Effect.gen(function* () {
      const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
      return yield* Effect.tryPromise({
        try: () => execution.start(spec, proxy._tag === "Some" ? proxy.value : undefined),
        catch: (cause) => executionFailure("Could not start transfer execution.", cause),
      });
    });
  const resume: TransferManagerShape["resume"] = (transferId) =>
    Effect.gen(function* () {
      const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
      yield* ensureRecovered();
      yield* Effect.tryPromise({
        try: () => execution.resume(transferId, proxy._tag === "Some" ? proxy.value : undefined),
        catch: (cause) => executionFailure("Could not resume transfer.", cause),
      });
    });
  const targetConnected: TransferManagerShape["targetConnected"] = (targetId) =>
    Effect.gen(function* () {
      const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
      yield* ensureRecovered();
      yield* Effect.tryPromise({
        try: () =>
          execution.targetConnected(targetId, proxy._tag === "Some" ? proxy.value : undefined),
        catch: (cause) =>
          executionFailure("Could not recover transfers for connected target.", cause),
      });
    });
  const saveResults: TransferManagerShape["saveResults"] = (transferId, published, warnings) =>
    Effect.gen(function* () {
      const snapshot = (yield* listSnapshots()).find((item) => item.transferId === transferId);
      if (!snapshot) {
        return yield* new TransferJournalError({
          message: `Transfer ${transferId} does not exist.`,
        });
      }
      const latest = progress.get(transferId)?.current() ?? snapshot;
      const updated = { ...latest, published, warnings };
      yield* updateTransferSnapshot(sql, updated, now());
      progress.get(transferId)?.replace(updated);
      notify(updated);
    });
  const attachAvailableProxy = Effect.gen(function* () {
    const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
    execution.attachProxy(proxy._tag === "Some" ? proxy.value : undefined);
  });
  const subscribe: TransferManagerShape["subscribe"] = (transferId, listener) =>
    Effect.gen(function* () {
      yield* ensureRecovered();
      yield* attachAvailableProxy;
      const snapshot = (yield* listSnapshots()).find((item) => item.transferId === transferId);
      if (!snapshot) {
        return yield* new TransferJournalError({
          message: `Transfer ${transferId} does not exist.`,
        });
      }
      let listeners = subscribers.get(transferId);
      if (!listeners) subscribers.set(transferId, (listeners = new Set()));
      listeners.add(listener);
      listener(exposeExecutionMetadata(snapshot));
      return () => {
        listeners?.delete(listener);
        if (listeners?.size === 0) subscribers.delete(transferId);
      };
    });
  const subscribeAll: TransferManagerShape["subscribeAll"] = (listener) =>
    Effect.gen(function* () {
      yield* ensureRecovered();
      yield* attachAvailableProxy;
      const pending = new Map<string, TransferSnapshot>();
      let initialized = false;
      const trackedListener = (snapshot: TransferSnapshot) => {
        if (initialized) listener(snapshot);
        else pending.set(snapshot.transferId, snapshot);
      };
      allSubscribers.add(trackedListener);
      const snapshots = yield* listSnapshots().pipe(
        Effect.onError(() =>
          Effect.asVoid(Effect.sync(() => allSubscribers.delete(trackedListener))),
        ),
      );
      for (const snapshot of snapshots) {
        listener(exposeExecutionMetadata(progress.get(snapshot.transferId)?.current() ?? snapshot));
      }
      initialized = true;
      for (const snapshot of pending.values()) listener(snapshot);
      pending.clear();
      return () => allSubscribers.delete(trackedListener);
    });
  const runControl = (operation: () => Promise<void>, message: string) =>
    Effect.tryPromise({ try: operation, catch: (cause) => executionFailure(message, cause) });
  const cancel: TransferManagerShape["cancel"] = (transferId) =>
    Effect.gen(function* () {
      const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
      yield* runControl(
        () => execution.cancel(transferId, proxy._tag === "Some" ? proxy.value : undefined),
        "Could not cancel transfer.",
      );
    });
  const resumeAll: TransferManagerShape["resumeAll"] = () =>
    Effect.gen(function* () {
      const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
      yield* ensureRecovered();
      yield* runControl(
        () => execution.resumeAll(proxy._tag === "Some" ? proxy.value : undefined),
        "Could not resume all transfers.",
      );
    });
  const cancelAll: TransferManagerShape["cancelAll"] = () =>
    Effect.gen(function* () {
      const proxy = yield* Effect.serviceOption(RemoteAgentTransferProxy);
      yield* ensureRecovered();
      yield* runControl(
        () => execution.cancelAll(proxy._tag === "Some" ? proxy.value : undefined),
        "Could not cancel all transfers.",
      );
    });

  return {
    create,
    startResolved,
    pause: (transferId) =>
      runControl(() => execution.pause(transferId), "Could not pause transfer."),
    pauseAll: () => runControl(() => execution.pauseAll(), "Could not pause all transfers."),
    resume,
    resumeAll,
    cancel,
    cancelAll,
    targetConnected,
    subscribe,
    subscribeAll,
    list: () =>
      Effect.gen(function* () {
        yield* ensureRecovered();
        yield* attachAvailableProxy;
        return (yield* listSnapshots()).map(exposeExecutionMetadata);
      }),
    publication: (transferId) =>
      ensureRecovered().pipe(Effect.flatMap(() => getTransferPublicationRow(sql, transferId))),
    updateProgress,
    transition: (transferId, event) =>
      ensureRecovered().pipe(Effect.flatMap(() => transition(transferId, event))),
    saveResults,
    enqueueCleanup: (targetId, transferId) =>
      enqueueTransferCleanup(sql, targetId, transferId, now()),
    pendingCleanup: (targetId) => listTransferCleanup(sql, targetId),
    removeHostFiles: (targetId) =>
      Effect.gen(function* () {
        const proxy = yield* RemoteAgentTransferProxy;
        yield* ensureRecovered();
        yield* runControl(
          () => execution.removeOwnedFiles(targetId, proxy),
          "Could not safely remove owned transfer files.",
        );
      }),
  } satisfies TransferManagerShape;
});

export const TransferManagerLive = Layer.effect(TransferManager, makeTransferManager);
