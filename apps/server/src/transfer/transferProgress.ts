import type {
  TransferActiveFile,
  TransferSnapshot,
  TransferWarning,
} from "@bigbud/contracts/transfer/transfer.schema.ts";

export interface TransferProgressSample {
  readonly bytesDone: number;
  readonly bytesTotal: number;
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly savedByDelta: number;
  readonly activeFiles?: ReadonlyArray<TransferActiveFile> | undefined;
  readonly warnings?: ReadonlyArray<TransferWarning>;
  readonly now: number;
}

const SNAPSHOT_INTERVAL_MS = 250;
const JOURNAL_INTERVAL_MS = 1_000;

/** Adds a bounded moving-rate estimate and throttles UI and durable progress independently. */
export class TransferProgressTracker {
  private lastSnapshotAt = Number.NEGATIVE_INFINITY;
  private lastJournalAt = Number.NEGATIVE_INFINITY;
  private previousBytes = 0;
  private previousAt = 0;
  private rateBytesPerSecond = 0;

  constructor(private snapshot: TransferSnapshot) {}

  current(): TransferSnapshot {
    return this.snapshot;
  }

  replace(snapshot: TransferSnapshot): void {
    this.snapshot = snapshot;
  }

  update(sample: TransferProgressSample): {
    readonly snapshot: TransferSnapshot;
    readonly publish: boolean;
    readonly journal: boolean;
  } {
    const progress = {
      ...sample,
      bytesDone: Math.min(sample.bytesTotal, Math.max(this.snapshot.bytesDone, sample.bytesDone)),
      filesDone: Math.min(sample.filesTotal, Math.max(this.snapshot.filesDone, sample.filesDone)),
    };
    const elapsed = progress.now - this.previousAt;
    if (this.previousAt > 0 && elapsed > 0 && progress.bytesDone >= this.previousBytes) {
      const instant = ((progress.bytesDone - this.previousBytes) * 1_000) / elapsed;
      this.rateBytesPerSecond = this.rateBytesPerSecond
        ? this.rateBytesPerSecond * 0.7 + instant * 0.3
        : instant;
    }
    this.previousBytes = progress.bytesDone;
    this.previousAt = progress.now;
    this.snapshot = {
      ...this.snapshot,
      bytesDone: progress.bytesDone,
      bytesTotal: progress.bytesTotal,
      filesDone: progress.filesDone,
      filesTotal: progress.filesTotal,
      savedByDelta: progress.savedByDelta,
      ...(progress.activeFiles !== undefined ? { activeFiles: progress.activeFiles } : {}),
      ...(progress.warnings !== undefined ? { warnings: progress.warnings } : {}),
      ...(this.rateBytesPerSecond > 0
        ? {
            rateBytesPerSecond: this.rateBytesPerSecond,
            etaSeconds:
              progress.bytesTotal > progress.bytesDone
                ? Math.ceil((progress.bytesTotal - progress.bytesDone) / this.rateBytesPerSecond)
                : 0,
          }
        : {}),
    };
    const publish = sample.now - this.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS;
    const journal = sample.now - this.lastJournalAt >= JOURNAL_INTERVAL_MS;
    if (publish) this.lastSnapshotAt = sample.now;
    if (journal) this.lastJournalAt = sample.now;
    return { snapshot: this.snapshot, publish, journal };
  }
}
